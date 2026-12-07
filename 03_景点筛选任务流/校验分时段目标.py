import json
import re
import unicodedata


PERIODS = {"AM": "上午", "PM": "下午", "EVENING": "晚上"}
FIELDS = ("requestedCount", "areaPreference", "themePreference")


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and "params" in params:
        params = params["params"]
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


def read_object(value, markers, wrappers):
    for _ in range(5):
        if isinstance(value, dict):
            if any(key in value for key in markers):
                return value
            nested = next((value[k] for k in wrappers if value.get(k) not in (None, "")), None)
            if nested is None:
                return value
            value = nested
        elif isinstance(value, str):
            text = value.strip().lstrip("\ufeff").strip()
            fence = re.fullmatch(r"```(?:json)?\s*([\s\S]*?)\s*```", text, flags=re.I)
            try:
                value = json.loads(fence[1] if fence else text)
            except (ValueError, TypeError, RecursionError):
                return None
        else:
            return None
    return value if isinstance(value, dict) else None


def clean_text(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    return None if value.casefold() in {"", "null", "none", "undefined"} else value


def visible_text(value, limit=140):
    value = " ".join((clean_text(value) or "").split())[:limit]
    return value.translate(str.maketrans("*`<>[]", "＊｀＜＞［］"))


def integer(value, count=False):
    if type(value) is int:
        return value if value >= 0 else None
    value = unicodedata.normalize("NFKC", clean_text(value) or "")
    rule = r"([0-9]{1,6})(?:\s*[个处])?" if count else r"([0-9]{1,3})"
    match = re.fullmatch(rule, value)
    return int(match[1]) if match else None


def label(day_index, period):
    return (f"第 {day_index} 天" if day_index is not None else "每天") + PERIODS[period]


def plan_days(plan):
    rows = plan.get("days") if isinstance(plan, dict) else None
    if not isinstance(rows, list) or not rows:
        raise ValueError("没有收到每日活动时段，请先生成活动时段。")

    days, indices, slot_keys, ids = [], set(), set(), set()
    for day in rows:
        index = day.get("dayIndex") if isinstance(day, dict) else None
        if type(index) is not int or index < 1 or index in indices or not isinstance(day.get("slots"), list):
            raise ValueError("每日时段的天数或格式有误，请重新生成活动时段。")
        indices.add(index)
        by_period = {}
        for slot in day["slots"]:
            if not isinstance(slot, dict):
                raise ValueError("有一段活动时段无法读取，请重新生成。")
            period, slot_id = slot.get("period"), clean_text(slot.get("slotId"))
            if not isinstance(period, str) or period not in PERIODS or period in by_period or not slot_id or slot_id in ids or type(slot.get("askCount")) is not bool:
                raise ValueError("活动时段缺少编号、可选状态，或出现重复时段。")
            ids.add(slot_id)
            slot_keys.add((index, period))
            by_period[period] = slot
        days.append({"dayIndex": index, "localDate": day.get("localDate"), "slots": [by_period[p] for p in PERIODS if p in by_period]})
    days.sort(key=lambda day: day["dayIndex"])
    return days, slot_keys


def updates(data, key, slot_keys, questions):
    rows = data.get(key, [])
    if not isinstance(rows, list):
        questions.append("请按「上午 1 个、下午 2 个」或「第 2 天上午 1 个」再说明一次。")
        return {}
    result = {}
    for row in rows:
        if not isinstance(row, dict):
            questions.append("请说明想安排景点的是上午、下午还是晚上？")
            continue
        period = (clean_text(row.get("period")) or "").upper()
        if period not in PERIODS:
            questions.append("这条要求适用于上午、下午还是晚上？")
            continue
        index = integer(row.get("dayIndex")) if key == "overrides" else None
        if key == "overrides" and (index, period) not in slot_keys:
            questions.append(f"你说的{PERIODS[period]}是哪一天？请用行程中的第几天说明。")
            continue

        fields = result.setdefault((index, period), {})
        raw = row.get("requestedCount")
        patch = {"areaPreference": clean_text(row.get("areaPreference")), "themePreference": clean_text(row.get("themePreference"))}
        if raw is not None and (not isinstance(raw, str) or clean_text(raw) is not None):
            patch["requestedCount"] = integer(raw, count=True)
            if patch["requestedCount"] is None:
                questions.append(f"{label(index, period)}想去几个景点？请给一个整数，不安排就填 0。")
        for field, value in patch.items():
            if value is None:
                continue
            if field in fields and fields[field] != value:
                what = {"requestedCount": "去几个景点", "areaPreference": "想在哪个片区", "themePreference": "想做哪类活动"}[field]
                questions.append(f"{label(index, period)}的两条要求不同，请确认{what}？")
            else:
                fields[field] = value
    return result


def merge_maps(old, new):
    for key, patch in new.items():
        old.setdefault(key, {}).update(patch)
    return old


def records(data):
    rows = []
    for (index, period), fields in sorted(data.items(), key=lambda pair: (pair[0][0] or 0, list(PERIODS).index(pair[0][1]))):
        if not fields:
            continue
        row = {"period": period, **{field: fields.get(field) for field in FIELDS}}
        if index is not None:
            row["dayIndex"] = index
        rows.append(row)
    return rows


def resolve(days, defaults, overrides):
    result, missing, conflicts, conflict_questions = [], [], [], []
    available_periods = {slot["period"] for day in days for slot in day["slots"] if slot["askCount"]}
    for period in PERIODS:
        count = defaults.get((None, period), {}).get("requestedCount")
        if count and period not in available_periods:
            reason = f"目前各天的{PERIODS[period]}都没有可选时段。"
            conflicts.append({"dayIndex": None, "period": period, "slotId": None, "requestedCount": count, "reason": reason})
            conflict_questions.append(f"{reason}想把原定的 {count} 个景点改到哪一段，还是取消？")

    for day in days:
        index = day["dayIndex"]
        slots = []
        for slot in day["slots"]:
            period, allowed = slot["period"], slot["askCount"]
            values = dict(defaults.get((None, period), {})) if allowed else {}
            values.update(overrides.get((index, period), {}))
            count = values.get("requestedCount")
            pointer = {"dayIndex": index, "period": period, "slotId": slot["slotId"]}
            if not allowed:
                status = "blocked"
                if count:
                    status = "conflict"
                    why = "要留给返程" if slot.get("availabilityStatus") == "closed_for_return" else "当前作息没有预留活动时间"
                    reason = f"{label(index, period)}{why}。"
                    conflicts.append({**pointer, "requestedCount": count, "reason": reason})
                    conflict_questions.append(f"{reason}原本想去的 {count} 个景点，改到哪一段，还是取消？")
            elif count is None:
                status = "missing_count"
                missing.append(pointer)
            elif count == 0:
                status = "skip"
            else:
                status = "requested"
            slots.append({**slot, **{field: values.get(field) for field in FIELDS}, "targetStatus": status, "includeInRecommendation": status == "requested"})
        result.append({**day, "slots": slots})
    return result, missing, conflicts, conflict_questions


def day_summary(day):
    parts = []
    for slot in day["slots"]:
        period = PERIODS[slot["period"]]
        count = slot["requestedCount"]
        status = slot["targetStatus"]
        if status == "conflict":
            why = "与返程冲突" if slot.get("availabilityStatus") == "closed_for_return" else "当前无活动窗口"
            parts.append(f"{period}想去 {count} 个（{why}）")
        elif status == "blocked":
            if slot.get("availabilityStatus") == "closed_for_return":
                parts.append(f"{period}留给返程")
        elif status == "missing_count":
            parts.append(f"{period}数量待填")
        elif status == "skip":
            parts.append(f"{period}不安排")
        else:
            tags = [visible_text(slot[key], 38) for key in ("areaPreference", "themePreference") if slot[key]]
            if slot.get("availabilityStatus") == "pending_transport":
                tags.append("待交通确认")
            suffix = f"（{'，'.join(tags)}）" if tags else ""
            parts.append(f"{period}想去 {count} 个{suffix}")
    return f"第 {day['dayIndex']} 天：" + ("；".join(parts) if parts else "没有可选时段") + "。"


def finish(payload, message):
    return {
        "slotTargetsJson": json.dumps(payload, ensure_ascii=False),
        "targetsText": message,
        "targetsStatus": payload["status"],
    }


async def main(args: Args) -> Output:
    plan = read_object(get_param(args, "daySlotsJson"), ("days",), ("daySlotsJson",))
    try:
        days, slot_keys = plan_days(plan)
        if not any(slot["askCount"] for day in days for slot in day["slots"]):
            raise ValueError("当前没有可选择的活动时段，请先检查或修改作息。")
    except ValueError as error:
        return finish({"status": "invalid_input", "days": [], "errors": [str(error)]}, str(error))

    raw = get_param(args, "targetsRaw")
    if raw is None or raw == "":
        raw = get_param(args, "finalContent") or get_param(args, "output")
    data = read_object(raw, ("defaults", "overrides", "questions", "pacePreference"), ("finalContent", "output", "slotTargetsJson"))
    if data is None:
        message = "这次没能整理出数量。请按「上午 1 个、下午 2 个、晚上不安排」这样的方式再说一次。"
        return finish({"status": "invalid_input", "days": [], "errors": [message]}, message)

    previous = read_object(get_param(args, "previousTargetsJson"), ("defaults", "overrides"), ("slotTargetsJson",)) or {}
    if previous.get("selectedDestination") and previous["selectedDestination"] != plan.get("selectedDestination"):
        previous = {}
    code_questions = []
    defaults = merge_maps(updates(previous, "defaults", slot_keys, []), updates(data, "defaults", slot_keys, code_questions))
    overrides = merge_maps(updates(previous, "overrides", slot_keys, []), updates(data, "overrides", slot_keys, code_questions))
    pace = clean_text(data.get("pacePreference")) or clean_text(previous.get("pacePreference"))
    days, missing, conflicts, conflict_questions = resolve(days, defaults, overrides)

    model_questions = data.get("questions", [])
    if isinstance(model_questions, str):
        model_questions = [model_questions]
    model_questions = [visible_text(item) for item in model_questions if clean_text(item)] if isinstance(model_questions, list) else []
    candidates = conflict_questions + code_questions + model_questions
    if missing:
        locations = "、".join(label(row["dayIndex"], row["period"]) for row in missing[:5])
        more = f"等 {len(missing)} 段" if len(missing) > 5 else ""
        candidates.append(f"{locations}{more}还没填写数量。每段想去几个？不安排可填 0。")
    questions = list(dict.fromkeys(candidates))[:2]
    recommendable = any(slot["includeInRecommendation"] for day in days for slot in day["slots"])
    status = "need_input" if questions else ("ready" if recommendable else "no_spots_requested")

    lines = ["已记录各时段想去的景点数量：", *(day_summary(day) for day in days[:6])]
    if len(days) > 6:
        lines.append(f"另 {len(days) - 6} 天的设置也已保留。")
    if pace:
        lines.append(f"安排偏好：{visible_text(pace)}。")
    if questions:
        lines += ["", *questions]
    elif status == "no_spots_requested":
        lines += ["", "这些时段都不安排景点，可以保留给交通和休息。"]

    return finish({
        "schemaVersion": "slot-targets-v1",
        "status": status,
        "selectedDestination": plan.get("selectedDestination"),
        "tripDays": plan.get("tripDays") or len(days),
        "days": days,
        "defaults": records(defaults),
        "overrides": records(overrides),
        "pacePreference": pace,
        "missingSlots": missing,
        "conflicts": conflicts,
        "questions": questions,
    }, "\n".join(lines))
