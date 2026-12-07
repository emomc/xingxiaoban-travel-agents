"""Continue manual attraction selection in one flow, with a reviewed confirmation step."""

import hashlib
import hmac
import json
import re
import unicodedata

from 角色执行 import execute


MANUAL_REQUEST = (
    "可以先采用团队建议作息：早餐 07:30–08:30、午餐 11:30–12:30、"
    "午休 12:30–13:30、晚餐 17:30–19:00。住宿和首末日交通时段先留待核实。\n\n"
    "如果同意，请回复「采用建议作息」，再另起一行写每个要安排的时段和场馆；"
    "同一时段可以写多个，用顿号分开。没有填写的时段先留空。\n"
    "格式：\n采用建议作息\n第1天下午：你想去的场馆\n第2天上午：另一家场馆\n第2天下午：留给返程\n\n"
    "如果已有固定场次，可在馆名后写起止时间，例如「场馆名（14:00–15:00）」。"
)

CONFIRM_TEXT = "确认每日景点"
_LINE = re.compile(r"^(?:第\s*)?([0-9０-９一二两三四五六七八九十]{1,3})\s*[天日]\s*(上午|下午|晚上|晚间)\s*[:：]\s*(.*?)$")
_TIME = re.compile(r"\s*[（(]\s*([0-9０-９]{1,2}[:：][0-9０-９]{2})\s*(?:[–—－~-]|到|至)\s*([0-9０-９]{1,2}[:：][0-9０-９]{2})\s*[）)]\s*$")
_CLOCK = re.compile(r"[0-9０-９]{1,2}[:：][0-9０-９]{2}")
_CLOCK_AMBIGUOUS = re.compile(r"[0-9０-９一二两三四五六七八九十]{1,3}\s*(?:点|时)(?:钟|半|分|到|至|[–—~-])")
_PERIODS = {"上午": "AM", "下午": "PM", "晚上": "EVENING", "晚间": "EVENING"}
_SKIP = {"0", "无", "不安排", "不去", "空", "留空", "留给返程", "返程", "交通", "留给交通"}
_DIGITS = dict(zip("一二三四五六七八九", range(1, 10)), 两=2)


def _day(value):
    value = unicodedata.normalize("NFKC", value)
    if value.isdecimal():
        return int(value)
    if value in _DIGITS:
        return _DIGITS[value]
    if re.fullmatch(r"[一二两三四五六七八九]?十[一二三四五六七八九]?", value):
        left, _, right = value.partition("十")
        return _DIGITS.get(left, 1) * 10 + _DIGITS.get(right, 0)
    return None


def _clock(value):
    hour, minute = map(int, unicodedata.normalize("NFKC", value).split(":"))
    if hour > 23 or minute > 59:
        raise ValueError("固定场次请用有效的 24 小时时间，例如 14:00–15:00。")
    return f"{hour:02d}:{minute:02d}"


def _split_names(value):
    start, depth, items = 0, 0, []
    for index, char in enumerate(value):
        if char in "（(":
            depth += 1
        elif char in "）)":
            depth -= 1
            if depth < 0:
                raise ValueError("场馆名称或场次的括号未配对。")
        elif depth == 0 and char in "、，,；;":
            items.append(value[start:index].strip())
            start = index + 1
    if depth:
        raise ValueError("场馆名称或场次的括号未配对。")
    return items + [value[start:].strip()]


def _read_lines(raw, days):
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("请写明是否采用建议作息，以及每个时段要去的场馆。")
    if len(raw) > 5000:
        raise ValueError("这份场馆安排太长；请按已选天数分时段填写。")
    raw = re.sub(r"(?i)</?(?:p|div)>|<br\s*/?>", "\n", raw)
    raw = re.sub(r"[ \t\u00a0\u3000;；]+(?=(?:第\s*)?[0-9０-９一二两三四五六七八九十]{1,3}\s*[天日]\s*(?:上午|下午|晚上|晚间)\s*[:：])", "\n", raw)
    routine_approved, seen, items = False, set(), []
    for line in raw.splitlines():
        line = line.strip().removeprefix("- ").strip().rstrip("。；;！!")
        if not line:
            continue
        if line == "采用建议作息":
            routine_approved = True
            continue
        match = _LINE.fullmatch(line)
        if not match:
            raise ValueError("请把每个时段另起一行，例如「第1天下午：场馆名」。")
        day, label, names = match.groups()
        index = _day(day)
        if not index or index > days:
            raise ValueError(f"这趟行程共 {days} 天，填写的日序超出范围。")
        period = _PERIODS[label]
        slot_id = f"D{index:02d}-{period}"
        if slot_id in seen:
            raise ValueError(f"第 {index} 天{label}重复填写，请把场馆合并到同一行。")
        seen.add(slot_id)
        if unicodedata.normalize("NFKC", names.strip()) in _SKIP:
            continue
        names = _split_names(names)
        if len(names) > 8:
            raise ValueError(f"第 {index} 天{label}列了超过 8 个场馆，请分时段或先减少。")
        slot_names = set()
        for item in names:
            fixed = _TIME.search(item)
            start = end = None
            if fixed:
                start, end = _clock(fixed[1]), _clock(fixed[2])
                if start >= end:
                    raise ValueError("固定场次的结束时间必须晚于开始时间。")
                item = item[:fixed.start()].strip()
            if _CLOCK.search(item) or _CLOCK_AMBIGUOUS.search(item):
                raise ValueError("如果有固定场次，请在馆名后写完整起止时间，例如「场馆名（14:00–15:00）」。")
            if not item or len(item) > 60 or unicodedata.normalize("NFKC", item) in _SKIP or not any(char.isalnum() for char in item):
                raise ValueError(f"第 {index} 天{label}缺少有效场馆名称。")
            if item.casefold() in slot_names:
                raise ValueError(f"第 {index} 天{label}重复写了同一个场馆。")
            slot_names.add(item.casefold())
            items.append({"slotId": slot_id, "name": item, "fixedStart": start, "fixedEnd": end})
    if not routine_approved:
        raise ValueError("还没有确认采用团队建议作息；同意时请另起一行写「采用建议作息」。")
    if not items:
        raise ValueError("目前没有填写场馆，请至少选一个要去的地点。")
    return items


def _routine_template(*, no_evening):
    protected = [("breakfast", "07:30", "08:30"), ("lunch", "11:30", "12:30"),
                 ("rest", "12:30", "13:30"), ("dinner", "17:30", "19:00")]
    activities = [("AM", "08:30", "11:30"), ("PM", "13:30", "17:30")]
    if not no_evening:
        activities.append(("EVENING", "19:00", "20:30"))
    return {
        "protectedWindows": [{"type": kind, "start": start, "end": end, "endDayOffset": 0}
                             for kind, start, end in protected],
        "proposedActivityWindows": [{"period": period, "start": start, "end": end}
                                    for period, start, end in activities],
    }


def _result(status, reply, *, token="", spot=""):
    return {"status": status, "replyText": reply, "previewToken": token, "spotSelectionJson": spot}


def _fingerprint(state, review_json, routine_json):
    data = [state["tripId"], state["revision"], json.loads(review_json), json.loads(routine_json)]
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


async def resume_manual(state, selection_text, *, confirmation_text=None, preview_token=None, allow_test_evidence=False):
    """Rebuild from the trusted reply; only a separately approved exact preview may emit a handoff.

    Bind both the first reply and preview token from prior workflow nodes. The token detects a
    stale preview; it is not authentication, and should not be sent to the chat UI.
    """
    if (not isinstance(state, dict) or state.get("schemaVersion") != "trip-state-v1"
            or not isinstance(state.get("selection"), dict) or not isinstance(state.get("tripId"), str)
            or not state["tripId"] or type(state.get("revision")) is not int or state["revision"] < 1):
        return _result("invalid_state", "当前行程单缺失，先打开或确认这次研学的行程单。")

    async def step(name, **inputs):
        return await execute("03", {"step": name, **inputs}, allow_test_evidence=allow_test_evidence)

    demand = await step("intake", selectionJson=state["selection"])
    if demand["requirementStatus"] != "ready":
        return _result("needs_input", demand["questionText"])
    demand_json = demand["demandJson"]
    conditions = json.loads(demand_json)["conditions"]
    days = conditions["tripDays"]
    if not 1 <= days <= 30:
        return _result("needs_input", "一次可分配 1 至 30 天的景点；请缩短或分段处理。")
    try:
        items = _read_lines(selection_text, days)
    except ValueError as error:
        return _result("needs_input", f"{error}\n\n{MANUAL_REQUEST}")

    constraints = conditions.get("hardConstraints") or []
    no_evening = any(re.search(r"(?:不|禁止|不得|取消)\s*(?:安排|进行)?\s*(?:夜间|晚间|晚上|夜游)", item) for item in constraints)
    if no_evening and any(item["slotId"].endswith("-EVENING") for item in items):
        return _result("conflict", "行程单要求不安排夜间活动，请把晚间场馆移到上午或下午再复检。")
    if any(re.search(r"(?:早餐|午餐|午饭|晚餐|晚饭|午休|作息|睡眠|就寝).*\d|\d.*(?:早餐|午餐|午饭|晚餐|晚饭|午休|作息|睡眠|就寝)", item) for item in constraints):
        return _result("needs_input", "行程单已有具体餐休要求，请使用自定义作息分支核对时间后再选场馆。")

    routine = await step("routine", demandJson=demand_json, routineRaw=_routine_template(no_evening=no_evening))
    if routine["routineStatus"] != "ready":
        return _result("needs_input", routine["routineText"])
    slots = await step("slots", demandJson=demand_json, routineJson=routine["routineJson"])
    if slots["slotsStatus"] != "ready":
        return _result("needs_input", slots["slotQuestionText"])
    slot_json = slots["daySlotsJson"]
    slot_index = {slot["slotId"]: (day["dayIndex"], slot) for day in json.loads(slot_json)["days"] for slot in day["slots"]}
    counts = {}
    for item in items:
        index, slot = slot_index[item["slotId"]]
        if slot.get("askCount") is not True:
            period_label = {"AM": "上午", "PM": "下午", "EVENING": "晚上"}[slot["period"]]
            return _result("conflict", f"第 {index} 天{period_label}没有可用活动窗口；请移动该时段的场馆。")
        key = (index, slot["period"])
        counts[key] = counts.get(key, 0) + 1
    targets = await step("targets", daySlotsJson=slot_json, targetsRaw={
        "defaults": [{"period": period, "requestedCount": 0} for period in ("AM", "PM", "EVENING")],
        "overrides": [{"dayIndex": index, "period": period, "requestedCount": count}
                      for (index, period), count in counts.items()],
    })
    if targets["targetsStatus"] != "ready":
        return _result("needs_input", targets["targetsText"])

    target_json = targets["slotTargetsJson"]
    catalog = await step("catalog", demandJson=demand_json, slotTargetsJson=target_json,
                         catalogRaw={"spots": []}, evidenceJson={"sources": []})
    if catalog["catalogStatus"] != "manual_only":
        return _result("needs_input", "目前无法整理手填场馆，请检查是否有可用时段。")
    review = await step("review", slotTargetsJson=target_json, daySlotsJson=slot_json,
                        catalogJson=catalog["catalogJson"], choiceMode="自己填写", manualRaw={"items": items})
    if review["checkStatus"] not in {"needs_verification", "clear_on_known_data"}:
        return _result(review["checkStatus"], review["checkText"])

    review_json, routine_json = review["reviewJson"], slots["confirmedRoutineJson"]
    token = _fingerprint(state, review_json, routine_json)
    prefix = "已按你的回复采用建议作息，未填写时段先留空。\n\n"
    preview = prefix + review["checkText"] + "\n\n请核对以上场馆和场次；同意后回复「确认每日景点」。"
    if not isinstance(confirmation_text, str) or confirmation_text.strip().rstrip("。！!") != CONFIRM_TEXT:
        return _result("needs_confirmation", preview, token=token)
    if (not isinstance(preview_token, str) or not re.fullmatch(r"[0-9a-f]{64}", preview_token)
            or not hmac.compare_digest(token, preview_token)):
        return _result("stale_preview", "这次确认与当前景点草案不匹配，请重新核对。\n\n" + preview, token=token)
    handoff = await step("confirm", reviewJson=review_json, decision=CONFIRM_TEXT,
                         demandJson=demand_json, confirmedRoutineJson=routine_json)
    if handoff["handoffStatus"] != "ready" or not handoff["spotSelectionJson"]:
        return _result("not_confirmed", handoff["selectionText"])
    return _result("confirmed", handoff["selectionText"], spot=handoff["spotSelectionJson"])
