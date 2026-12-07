import hashlib
import json
import re


PERIODS = {"AM": "上午", "PM": "下午", "EVENING": "晚上"}
PROTECTED = {"breakfast": "早餐", "lunch": "午餐", "rest": "午休", "dinner": "晚餐", "sleep": "住宿休息"}
PAIR_RE = re.compile(r"(D\d{2}-(?:AM|PM|EVENING))[|·]([SM][A-F0-9]{10})", re.I)
CONFIRM = "确认每日景点"
ADJUST = "调整景点安排"
STOP = "保留草案并结束"


def param(args, key):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and isinstance(params.get("params"), dict):
        params = params["params"]
    return params.get(key) if isinstance(params, dict) else getattr(params, key, None)


def dump(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def text(data, limit=140):
    return re.sub(r"\s+", " ", data).strip()[:limit] if isinstance(data, str) else ""


def decoded(data):
    for _ in range(4):
        if not isinstance(data, str):
            break
        raw = data.strip().lstrip("\ufeff")
        match = re.fullmatch(r"\x60{3}(?:json)?\s*(.*?)\s*\x60{3}", raw, flags=re.I | re.S)
        try:
            data = json.loads(match[1] if match else raw)
        except (ValueError, TypeError):
            break
    return data


def obj(raw, marker):
    data = decoded(raw)
    for _ in range(4):
        if not isinstance(data, dict) or marker in data:
            break
        nested = next((data.get(key) for key in ("output", "finalContent", "data", "result") if data.get(key)), None)
        if nested is None:
            break
        data = decoded(nested)
    return data if isinstance(data, dict) else {}


def list_value(data):
    return data if isinstance(data, list) else []


def label(day, slot):
    return f"第 {day['dayIndex']} 天{PERIODS.get(slot.get('period'), '')}"


def minute(raw):
    match = re.fullmatch(r"([01]\d|2[0-3]):([0-5]\d)", text(raw, 15))
    return int(match[1]) * 60 + int(match[2]) if match else None


def span(start, end):
    a, b = minute(start), minute(end)
    return (a, b) if a is not None and b is not None and a < b else None


def overlap(a, b):
    return a and b and a[0] < b[1] and b[0] < a[1]


def slot_map(targets):
    return {
        slot["slotId"]: (day, slot)
        for day in list_value(targets.get("days")) if isinstance(day, dict) and type(day.get("dayIndex")) is int
        for slot in list_value(day.get("slots")) if isinstance(slot, dict) and isinstance(slot.get("slotId"), str)
    }


def selectable(slot):
    count = slot.get("requestedCount")
    return (slot.get("includeInRecommendation") is True and type(count) is int and count > 0
            and slot.get("askCount") is not False and slot.get("availabilityStatus") != "closed_for_return")


def questions(data):
    return [text(item) for item in list_value(data.get("questions")) if text(item)][:2]


def find_pairs(raw):
    # 平台多选可能返回单个字符串、JSON 数组、或包含 text/value 的对象。
    result = []
    unknown = []

    def walk(value, depth=0):
        if depth > 6:
            return
        value = decoded(value)
        if isinstance(value, list):
            for item in value[:80]:
                walk(item, depth + 1)
        elif isinstance(value, dict):
            for key in ("USER_INTERRUPTER_INPUT", "selected", "values", "answer", "value", "text"):
                if value.get(key) not in (None, "", []):
                    walk(value[key], depth + 1)
                    break
            else:
                unknown.append("无法识别的按钮数据")
        elif isinstance(value, str):
            matches = [(m[1].upper(), m[2].upper()) for m in PAIR_RE.finditer(value)]
            result.extend(matches)
            if value.strip() and not matches:
                unknown.append("无法识别的按钮文本")

    walk(raw)
    return list(dict.fromkeys(result)), unknown


def selected_item(spot, slot_id, origin, start=None, end=None):
    return {
        "slotId": slot_id,
        "spotId": spot["spotId"],
        "name": spot["name"],
        "area": spot.get("area"),
        "address": spot.get("address"),
        "activity": spot.get("activity"),
        "suggestedMinutes": spot.get("suggestedMinutes"),
        "sourceUrls": list_value(spot.get("sourceUrls")),
        "closedDates": list_value(spot.get("closedDates")),
        "origin": origin,
        "fixedStart": start,
        "fixedEnd": end,
    }


def add_manual(raw, slots, spots, city):
    slot_id = text(raw.get("slotId"), 22).upper()
    name = text(raw.get("name"), 65)
    if slot_id not in slots or not name:
        return None, "请说明场馆名称、哪一天和哪个时段。"
    day, slot = slots[slot_id]
    if not selectable(slot):
        return None, f"{label(day, slot)}已留空或不可安排，请选择另一时段。"
    start, end = text(raw.get("fixedStart"), 12), text(raw.get("fixedEnd"), 12)
    if (start or end) and not span(start, end):
        return None, f"请补全「{name}」的固定场次起止时间，或说明时间尚未确定。"
    explicit_id = text(raw.get("spotId"), 16).upper()
    if explicit_id:
        spot = spots.get(explicit_id)
        if spot is None or text(spot.get("name"), 65) != name:
            return None, f"没有在本轮目录中找到「{name}」对应的编号。"
    else:
        matches = [spot for spot in spots.values() if text(spot.get("name"), 65).casefold() == name.casefold()]
        if len(matches) > 1:
            return None, f"「{name}」有多个同名地点，请指明分馆或使用候选按钮。"
        spot = matches[0] if matches else None
    if spot is None:
        token = (city + "\x1f" + name).casefold()
        spot = {"spotId": "M" + hashlib.sha256(token.encode()).hexdigest()[:10].upper(), "name": name}
    return selected_item(spot, slot_id, "manual", start or None, end or None), ""


def missing(message, review_data=None):
    return {
        "reviewJson": dump(dict(review_data, checkStatus="need_input") if review_data else {}),
        "checkStatus": "need_input",
        "checkText": message,
        "decisionOptions": [{"text": ADJUST}, {"text": STOP}] if review_data else [],
    }


def check(items, slots, day_plan, city, revision):
    by_day, by_slot, by_spot = {}, {}, {}
    hard, pending, suggestions, lines = [], [], [], []
    for item in items:
        day, slot = slots[item["slotId"]]
        day_id = day["dayIndex"]
        point = label(day, slot)
        by_slot.setdefault(item["slotId"], []).append(item)
        by_day.setdefault(day_id, []).append(item)
        by_spot.setdefault(item["spotId"], set()).add(day_id)
        fixed = span(item.get("fixedStart"), item.get("fixedEnd"))
        if not selectable(slot):
            hard.append(f"{point}已留空或不可安排：{item['name']}。")
        if slot.get("availabilityStatus") == "pending_transport":
            pending.append(f"{point}实际到达、离开及接驳窗口待交通确认。")
        if item["origin"] == "manual" and not item["sourceUrls"]:
            pending.append(f"{item['name']}是手填景点，地址、预约和开放待核实。")
        else:
            pending.append(f"{item['name']}当日开放和团体接待待核实。")
        closed = next((row for row in list_value(item.get("closedDates"))
                       if isinstance(row, dict) and row.get("date") == day.get("localDate")
                       and row.get("sourceUrl")), None)
        if closed:
            hard.append(f"{point}「{item['name']}」官方公告已注明 {closed['date']} 闭馆：{closed['sourceUrl']}")
        if fixed:
            protected = []
            for row in list_value(day.get("protectedWindows")):
                if not isinstance(row, dict):
                    continue
                window = span(row.get("start"), row.get("end"))
                if overlap(fixed, window):
                    protected.append(PROTECTED.get(row.get("type"), "保护时间"))
            for blocked in protected:
                hard.append(f"{point}「{item['name']}」的固定场次与{blocked}重叠。")
            window = span(slot.get("start"), slot.get("end"))
            if window and (fixed[0] < window[0] or fixed[1] > window[1]):
                hard.append(f"{point}「{item['name']}」固定场次超出已确认时段。")
            known = span(slot.get("availableStart"), slot.get("availableEnd"))
            if known and (fixed[0] < known[0] or fixed[1] > known[1]):
                hard.append(f"{point}「{item['name']}」固定场次超出已核实的活动窗口。")

    for day_index, chosen in by_day.items():
        fixed = [(span(item.get("fixedStart"), item.get("fixedEnd")), item["name"]) for item in chosen]
        for i, (a, name_a) in enumerate(fixed):
            for b, name_b in fixed[i + 1:]:
                if overlap(a, b):
                    hard.append(f"第 {day_index} 天「{name_a}」与「{name_b}」的固定场次重叠。")
        if len({item["spotId"] for item in chosen}) > 1:
            pending.append(f"第 {day_index} 天场馆之间的接驳方式和时间待核实。")
    for item in items:
        if len(by_spot[item["spotId"]]) > 1:
            pending.append(f"「{item['name']}」跨天重复选择，请核对是不是不同活动。")

    for day, slot in slots.values():
        chosen = by_slot.get(slot["slotId"], [])
        if not selectable(slot) and not chosen:
            continue
        want = slot.get("requestedCount")
        point = label(day, slot)
        if type(want) is int and len(chosen) > want:
            hard.append(f"{point}选了 {len(chosen)} 个，超过已确认的 {want} 个；请减少选择或先修改数量。")
        elif type(want) is int and len(chosen) < want:
            suggestions.append(f"{point}还有 {want - len(chosen)} 个名额，可补选，也可保留空档。")
        rendered = [item["name"] + (f"（{item['fixedStart']}–{item['fixedEnd']}）" if item.get("fixedStart") else "")
                    for item in chosen]
        lines.append(f"{point}：{'、'.join(rendered) or '暂未选择'}。")

    hard = list(dict.fromkeys(hard))
    pending = list(dict.fromkeys(pending))
    status = "conflict" if hard else ("needs_verification" if pending else "clear_on_known_data")
    if not items:
        status = "need_input"
        suggestions.insert(0, "本轮还没选景点，请先添加至少一个。")
    check_text = [f"{city}每日景点草案（第 {revision} 版）", *lines]
    if hard:
        check_text.extend(["", "确定冲突：", *hard, "可换场次、移到其他活动时段或减少选择，再复检。"])
    if pending:
        check_text.extend(["", "待核实：", *pending[:12]])
        if len(pending) > 12:
            check_text.append(f"另有 {len(pending) - 12} 条保存在草案里。")
    if suggestions:
        check_text.extend(["", *suggestions[:8]])
    data = {"schemaVersion": "spot-review-v1", "selectedDestination": city, "revision": revision,
            "checkStatus": status, "conflicts": hard, "pendingChecks": pending, "suggestions": suggestions,
            "selectedSpots": items, "dayPlans": day_plan}
    options = [CONFIRM] if status in ("needs_verification", "clear_on_known_data") else []
    options.extend((ADJUST, STOP))
    return {"reviewJson": dump(data), "checkStatus": status, "checkText": "\n".join(check_text),
            "decisionOptions": [{"text": label} for label in options]}


def review(args, revise=False):
    targets = obj(param(args, "slotTargetsJson"), "days")
    actual = obj(param(args, "daySlotsJson"), "days")
    # 数量校验的输出只保留日序与活动时段，保护窗口须从生成活动时段另行绑定。
    raw_days = {row.get("dayIndex"): row for row in list_value(actual.get("days")) if isinstance(row, dict)}
    days = []
    for target_day in list_value(targets.get("days")):
        if not isinstance(target_day, dict):
            continue
        actual_day = raw_days.get(target_day.get("dayIndex"))
        if actual_day is None or not isinstance(actual_day.get("protectedWindows"), list):
            return missing("没有收到已确认的用餐和休息窗口，暂不能复检。")
        days.append(dict(target_day, protectedWindows=actual_day["protectedWindows"],
                         overnightWindow=actual_day.get("overnightWindow")))
    slots = slot_map({"days": days})
    if targets.get("status") != "ready" or not slots:
        return missing("没有收到已确认的分时段目标，请先填写数量。")
    catalog = obj(param(args, "catalogJson"), "spots")
    city = text(targets.get("selectedDestination") or catalog.get("selectedDestination"), 30)
    spots = {item["spotId"]: item for item in list_value(catalog.get("spots"))
             if isinstance(item, dict) and item.get("spotId") and item.get("name")}
    slot_options = catalog.get("slotOptions")
    if not isinstance(slot_options, dict):
        slot_options = {}
    items, revision = [], 1
    if revise:
        old = obj(param(args, "previousReviewJson"), "selectedSpots")
        raw = obj(param(args, "revisionRaw"), "changes")
        if old.get("selectedDestination") != city or not isinstance(old.get("selectedSpots"), list):
            return missing("没有找到本次景点草案，请重新选择。")
        if questions(raw):
            return missing("\n".join(questions(raw)), old)
        changes = list_value(raw.get("changes"))
        if not changes:
            return missing("请说清楚要增加、删除、移动或调整哪个场馆。", old)
        items = [dict(item) for item in old["selectedSpots"] if isinstance(item, dict) and item.get("slotId") in slots]
        for change in changes[:20]:
            if not isinstance(change, dict):
                return missing("修改内容无效，请再说一次。", old)
            action = change.get("op")
            if action == "add":
                new_item, error = add_manual(change, slots, spots, city)
                if error:
                    return missing(error, old)
                items.append(new_item)
                continue
            from_slot = text(change.get("slotId"), 24).upper()
            spot_id = text(change.get("spotId"), 16).upper()
            matched = [item for item in items if item.get("slotId") == from_slot and item.get("spotId") == spot_id]
            if len(matched) != 1:
                return missing("没有唯一匹配到要修改的景点，请给出具体日期、时段和场馆。", old)
            item = matched[0]
            if action == "remove":
                items.remove(item)
            elif action == "move":
                to = text(change.get("toSlotId"), 24).upper()
                if to not in slots or not selectable(slots[to][1]):
                    return missing("目标时段不可安排，请换一个时段。", old)
                if item.get("fixedStart"):
                    if change.get("clearFixedTime") is not True:
                        return missing(f"「{item['name']}」有固定场次。请明确是保留场次，还是取消原场次后移动。", old)
                    item["fixedStart"] = item["fixedEnd"] = None
                item["slotId"] = to
            elif action == "set_time":
                start, end = text(change.get("fixedStart"), 12), text(change.get("fixedEnd"), 12)
                if (start or end) and not span(start, end):
                    return missing("固定场次需要有效的起止时间。", old)
                if not start and change.get("clearFixedTime") is not True:
                    return missing("请明确新的固定场次，或明确取消固定时间。", old)
                item["fixedStart"], item["fixedEnd"] = start or None, end or None
            else:
                return missing("没有识别到可应用的修改。", old)
        revision = (old["revision"] if type(old.get("revision")) is int else 1) + 1
    else:
        mode = text(param(args, "choiceMode"))
        if mode == "自己多选":
            pairs, unknown = find_pairs(param(args, "selectedRaw"))
            if not pairs or unknown:
                return missing("没有收到有效的勾选。请重新选择，并点提交。")
            for key, spot_id in pairs:
                if (key not in slots or not selectable(slots[key][1]) or spot_id not in spots
                        or spot_id not in list_value(slot_options.get(key))):
                    return missing("有选项不属于本轮候选，请重新选择。")
                items.append(selected_item(spots[spot_id], key, "multi"))
        elif mode == "按目标帮我选":
            used = set()
            for key, (_, slot) in slots.items():
                if not selectable(slot):
                    continue
                ranked = list_value(slot_options.get(key))
                choices = [sid for sid in ranked if isinstance(sid, str) and sid in spots and sid not in used][:slot["requestedCount"]]
                for sid in choices:
                    items.append(selected_item(spots[sid], key, "suggested"))
                    used.add(sid)
        elif mode == "自己填写":
            raw = obj(param(args, "manualRaw"), "items")
            if questions(raw):
                return missing("\n".join(questions(raw)))
            for row in list_value(raw.get("items"))[:40]:
                if not isinstance(row, dict):
                    return missing("请按「第 2 天上午想去某场馆」的形式填写。")
                item, error = add_manual(row, slots, spots, city)
                if error:
                    return missing(error)
                items.append(item)
        else:
            return missing("请先选择自己多选、按目标帮选或手动填写。")

    distinct = {}
    for item in items:
        key = (item["slotId"], item["spotId"])
        other = distinct.get(key)
        if other and (item.get("fixedStart"), item.get("fixedEnd")) != (other.get("fixedStart"), other.get("fixedEnd")):
            return missing(f"「{item['name']}」有两个不同的固定时间，请明确保留哪一个。")
        distinct[key] = item
    return check(list(distinct.values()), slots, days, city, revision)


def confirm(args):
    result = obj(param(args, "reviewJson"), "selectedSpots")
    choice = text(param(args, "decision"))
    status = result.get("checkStatus")
    if choice != CONFIRM or status not in ("needs_verification", "clear_on_known_data") or result.get("conflicts"):
        return {"spotSelectionJson": "", "selectionText": "本轮尚未确认景点，请先完成选择并解决冲突。", "handoffStatus": "not_confirmed"}
    items = list_value(result.get("selectedSpots"))
    if not items:
        return {"spotSelectionJson": "", "selectionText": "本轮没有选择景点。", "handoffStatus": "not_confirmed"}
    demand = obj(param(args, "demandJson"), "conditions")
    routine = obj(param(args, "confirmedRoutineJson"), "protectedWindows")
    if routine.get("confirmed") is not True or demand.get("selectedDestination") != result.get("selectedDestination"):
        return {"spotSelectionJson": "", "selectionText": "缺少本次已确认作息或同一城市的需求，暂不能交接。", "handoffStatus": "not_confirmed"}
    by_slot = {}
    for item in items:
        by_slot.setdefault(item["slotId"], []).append(item["spotId"])
    days = []
    for row in list_value(result.get("dayPlans")):
        row = dict(row)
        row["slots"] = [dict(slot, selectedSpotIds=by_slot.get(slot["slotId"], []),
                             selectedCount=len(by_slot.get(slot["slotId"], []))) for slot in list_value(row.get("slots"))]
        days.append(row)
    payload = {"schemaVersion": "spot-selection-v2", "selectedDestination": result.get("selectedDestination"),
               "studyDirection": demand.get("studyDirection"), "conditions": demand.get("conditions"),
               "routine": routine, "dayPlans": days, "selectedSpots": items, "selectionConfirmed": True,
               "revision": result.get("revision"), "checkStatus": status, "conflicts": [],
               "pendingChecks": list_value(result.get("pendingChecks"))}
    lines = [f"已确认{result.get('selectedDestination', '')}景点意向："]
    for day in days:
        for slot in list_value(day.get("slots")):
            names = [item["name"] for item in items if item["slotId"] == slot["slotId"]]
            if names:
                lines.append(f"{label(day, slot)}：{'、'.join(names)}")
    if payload["pendingChecks"]:
        lines.extend(["", "待核实：", *payload["pendingChecks"][:10]])
    lines.append("这份清单供交通和路线排程复核。")
    return {"spotSelectionJson": dump(payload), "selectionText": "\n".join(lines), "handoffStatus": "ready"}


async def main(args: Args) -> Output:
    action = param(args, "action")
    if action in ("review", "revise"):
        return review(args, action == "revise")
    if action == "confirm":
        return confirm(args)
    raise ValueError("选择与复检：请把 action 配为 review、revise 或 confirm。")
