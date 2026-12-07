import json
import re
from datetime import date, datetime


PERIODS = {"MORNING": "上午", "AFTERNOON": "下午", "EVENING": "晚上"}
PROTECTED = {"breakfast": "早餐", "lunch": "午餐", "dinner": "晚餐", "lunchRest": "午休",
             "midday_rest": "午休", "lunch_rest": "午休", "rest": "休息", "sleep": "睡眠"}


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


def text(v):
    return v.strip() if isinstance(v, str) else ""


def objects(v):
    return [x for x in v if isinstance(x, dict)] if isinstance(v, list) else []


def messages(v):
    return [text(x) for x in v if text(x)] if isinstance(v, list) else []


def obj(v, *wrappers):
    for _ in range(3):
        if isinstance(v, str):
            try:
                v = json.loads(v)
            except (TypeError, ValueError):
                return {}
        elif isinstance(v, dict):
            wrapper = next((key for key in wrappers if key in v), None)
            if not wrapper:
                return v
            v = v[wrapper]
        else:
            return {}
    return v if isinstance(v, dict) else {}


def minute(v):
    t = text(v)
    if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", t):
        return None
    h, m = map(int, t.split(":"))
    return h * 60 + m


def span(s, e):
    a, b = minute(s), minute(e)
    return (a, b) if a is not None and b is not None and a < b else None


def clock(m):
    return f"{m // 60:02d}:{m % 60:02d}"


def day(v):
    try:
        return date.fromisoformat(text(v)).isoformat() if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text(v)) else None
    except ValueError:
        return None


def stamp(v):
    t = text(v)
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", t):
        return None
    try:
        return datetime.fromisoformat(t)
    except ValueError:
        return None


def overlap(a, b):
    return a and b and max(a[0], b[0]) < min(a[1], b[1])


def matching_city(a, b):
    return text(a).removesuffix("市") == text(b).removesuffix("市")


def duration(v):
    return v if type(v) is int and 1 <= v <= 1440 else None


def source(v):
    return text(v) if re.fullmatch(r"https?://[^\s<>]+", text(v), re.I) else None


def edge_time(links, a, b, when):
    if not when:
        return None
    eligible = [x for x in links if x.get("date") == when and x.get("fromSpotId") == a and x.get("toSpotId") == b
                and duration(x.get("minutes")) and source(x.get("sourceUrl"))]
    if not eligible:
        return None
    # 多条证据按最长时长核算，保留链接供复核。
    return max(eligible, key=lambda x: x["minutes"])


def result(status, summary, data=None):
    return {"status": status, "routeText": summary, "itineraryJson": json.dumps(data, ensure_ascii=False) if data else ""}



def _handoff_merge(args, fields):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and isinstance(params.get("params"), dict):
        params = params["params"]

    def read(name):
        return params.get(name) if isinstance(params, dict) else getattr(params, name, None)

    envelope = read("handoffJson")
    if isinstance(envelope, str):
        envelope = envelope.strip().lstrip("\ufeff")
        try:
            envelope = json.loads(envelope)
        except (TypeError, ValueError):
            # 超星对话框可能把 JSON 的双引号排版成 U+201C/U+201D。
            try:
                envelope = json.loads(envelope.translate({0x201C: 0x22, 0x201D: 0x22}))
            except (TypeError, ValueError):
                return args
    if not isinstance(envelope, dict):
        return args
    merged = {}
    for name in fields:
        explicit = read(name)
        if explicit is None or (isinstance(explicit, str) and not explicit.strip()):
            if name in envelope:
                merged[name] = envelope[name]
        else:
            merged[name] = explicit
    return merged


async def main(args: Args) -> Output:
    args = _handoff_merge(args, ('spotSelectionJson', 'attractionPlanJson', 'transportPlanJson', 'transportOptionId', 'linkEvidenceJson'))
    transport = obj(get_param(args, "transportPlanJson"), "transportPlanJson")
    spot = obj(get_param(args, "spotSelectionJson") or get_param(args, "attractionPlanJson"),
               "spotSelectionJson", "attractionPlanJson") or obj(transport.get("spotSelection"))
    city = text(spot.get("selectedDestination"))
    raw_days = objects(spot.get("dayPlans"))
    chosen = objects(spot.get("selectedSpots"))
    if spot.get("selectionConfirmed") is not True or not city or not raw_days or not chosen:
        return result("missing_input", "请先确认目的地、每日时段和选中的研学场馆。")
    if any(type(x.get("dayIndex")) is not int or x["dayIndex"] <= 0 for x in raw_days):
        return result("missing_input", "景点交接中的天数无效，请先修正。")
    raw_days.sort(key=lambda x: x["dayIndex"])
    if [x["dayIndex"] for x in raw_days] != list(range(1, len(raw_days) + 1)):
        return result("missing_input", "景点交接中的日序缺失或重复，请先修正。")
    conditions = obj(spot.get("conditions"))
    if transport and not matching_city(city, transport.get("destination")):
        return result("missing_input", "景点与交通交接的目的地不同，请使用同一次行程的数据。")
    old_spot = obj(transport.get("spotSelection"))
    if old_spot and {(x.get("slotId"), x.get("spotId")) for x in chosen} != {
            (x.get("slotId"), x.get("spotId")) for x in objects(old_spot.get("selectedSpots"))}:
        return result("missing_input", "场馆选择已变更，请重新核对交通接驳。")
    choice = text(get_param(args, "transportOptionId")) or text(transport.get("selectedOptionId"))
    option = next((x for x in objects(transport.get("options")) if x.get("optionId") == choice), None) if choice else None
    if choice and not option:
        return result("missing_input", "没有找到选中的交通方案，请核对编号。")
    conflicts = messages(spot.get("conflicts"))
    pending = messages(spot.get("pendingChecks")) + messages(transport.get("pendingChecks"))
    first = last = None
    if option and option.get("returnFeasibility") == "too_late":
        conflicts.append("所选交通方案按现有证据不能按时返校，需更换返程。")
    if option and option.get("usableForRouting") is True:
        first, last = stamp(option.get("firstActivityNotBefore")), stamp(option.get("lastActivityEndBy"))
        if not first or not last or first > last:
            first = last = None
            pending.append("所选交通方案的首末活动时间缺失或无效。")
    if not first or not last:
        pending.append("首日到场、末日离场及返校时间待核实。")
    if option:
        pending += messages(option.get("pendingChecks"))
    deadline = stamp(transport.get("returnDeadline"))
    arrival = stamp(option.get("schoolArrivalWithBufferAt")) if option else None
    if deadline and arrival and arrival > deadline:
        conflicts.append("所选交通方案预计到校时间（含缓冲）晚于返校截止。")
    links = objects(obj(get_param(args, "linkEvidenceJson"), "linkEvidenceJson").get("links"))
    plans = []
    seen_slots, assigned = set(), set()
    for raw_day in raw_days:
        index, date_text = raw_day["dayIndex"], day(raw_day.get("localDate"))
        label = f"第 {index} 天"
        protected = objects(raw_day.get("protectedWindows"))
        fixed_rows, timeline = [], []
        for slot in objects(raw_day.get("slots")):
            slot_id = text(slot.get("slotId"))
            if not slot_id or slot_id in seen_slots:
                return result("missing_input", "景点交接中的时段标识缺失或重复，请先修正。")
            seen_slots.add(slot_id)
            rows = [x for x in chosen if x.get("slotId") == slot_id]
            if not rows:
                continue
            allowed = span(slot.get("start"), slot.get("end"))
            actual = span(slot.get("availableStart"), slot.get("availableEnd"))
            if actual and allowed:
                allowed = (max(allowed[0], actual[0]), min(allowed[1], actual[1]))
            if date_text and allowed and first and last:
                if date_text == first.date().isoformat():
                    allowed = (max(allowed[0], first.hour * 60 + first.minute), allowed[1])
                if date_text == last.date().isoformat():
                    allowed = (allowed[0], min(allowed[1], last.hour * 60 + last.minute))
                if not first.date().isoformat() <= date_text <= last.date().isoformat():
                    allowed = None
            if slot.get("availabilityStatus") == "closed_for_return" or not allowed or allowed[0] >= allowed[1]:
                conflicts.append(f"{label} {PERIODS.get(slot.get('period'), slot_id)}无可用活动窗口。")
                allowed = None
            activities = []
            slot_fixed = []
            for spot_row in rows:
                sid = text(spot_row.get("spotId"))
                name = text(spot_row.get("name"))
                key = (slot_id, sid)
                if not sid or not name or key in assigned:
                    return result("missing_input", "选中场馆的名称或标识缺失，或同一时段出现重复。")
                assigned.add(key)
                fixed = span(spot_row.get("fixedStart"), spot_row.get("fixedEnd"))
                if (spot_row.get("fixedStart") or spot_row.get("fixedEnd")) and not fixed:
                    conflicts.append(f"{label}「{name}」固定场次缺少有效起止时间。")
                if fixed:
                    fixed_rows.append((fixed, spot_row))
                    slot_fixed.append(fixed)
                    if not allowed or fixed[0] < allowed[0] or fixed[1] > allowed[1]:
                        conflicts.append(f"{label}「{name}」固定场次超出可活动窗口。")
                    for p in protected:
                        if overlap(fixed, span(p.get("start"), p.get("end"))):
                            conflicts.append(f"{label}「{name}」与{PROTECTED.get(p.get('type'), '餐休保护时段')}冲突。")
                if date_text and any(x.get("date") == date_text and source(x.get("sourceUrl"))
                                     for x in objects(spot_row.get("closedDates"))):
                    conflicts.append(f"{label}「{name}」有当天闭馆来源。")
                activities.append({"spotId": sid, "name": name, "address": spot_row.get("address"),
                                   "activity": spot_row.get("activity"), "suggestedMinutes": duration(spot_row.get("suggestedMinutes")),
                                   "timeStatus": "fixed_input" if fixed else "period_draft",
                                   "start": clock(fixed[0]) if fixed else None, "end": clock(fixed[1]) if fixed else None,
                                   "sourceUrls": [x for x in messages(spot_row.get("sourceUrls")) if source(x)]})
            if allowed:
                # 场馆建议停留时间不做硬冲突；超出净窗口时提示压缩或调整。
                blocked = set()
                for p in protected:
                    w = span(p.get("start"), p.get("end"))
                    if w:
                        blocked.update(range(max(allowed[0], w[0]), min(allowed[1], w[1])))
                for a, b in slot_fixed:
                    blocked.update(range(max(allowed[0], a), min(allowed[1], b)))
                available_minutes = allowed[1] - allowed[0] - len(blocked)
                guess_minutes = sum((x["suggestedMinutes"] or 0) for x in activities if x["timeStatus"] == "period_draft")
                if guess_minutes > available_minutes:
                    pending.append(f"{label} {PERIODS.get(slot.get('period'), slot_id)}建议停留合计超出剩余时段，请减项或缩短停留。")
            if len(activities) > 1 and any(x["timeStatus"] == "period_draft" for x in activities):
                pending.append(f"{label} {PERIODS.get(slot.get('period'), slot_id)}需核对场馆之间的接驳和顺序。")
            timeline.append({"slotId": slot_id, "period": slot.get("period"),
                             "templateStart": slot.get("start"), "templateEnd": slot.get("end"),
                             "windowStart": clock(allowed[0]) if allowed else None,
                             "windowEnd": clock(allowed[1]) if allowed else None,
                             "activities": activities})
        fixed_rows.sort(key=lambda pair: pair[0])
        for i, (a, left) in enumerate(fixed_rows):
            for b, right in fixed_rows[i + 1:]:
                if overlap(a, b):
                    conflicts.append(f"{label}「{left['name']}」与「{right['name']}」固定场次重叠。")
        for (a, left), (b, right) in zip(fixed_rows, fixed_rows[1:]):
            if left.get("spotId") == right.get("spotId") or overlap(a, b):
                continue
            edge = edge_time(links, left.get("spotId"), right.get("spotId"), date_text)
            if not edge:
                pending.append(f"{label}「{left['name']}」到「{right['name']}」接驳时间待核实。")
            elif a[1] + edge["minutes"] > b[0]:
                conflicts.append(f"{label}两个固定场次之间不足以完成接驳：{edge['sourceUrl']}")
        plans.append({"dayIndex": index, "localDate": date_text, "timeline": timeline,
                      "protectedWindows": protected, "overnightWindow": raw_day.get("overnightWindow")})
    if len(assigned) != len(chosen):
        return result("missing_input", "存在没有对应活动时段的场馆，请重新确认选场数据。")
    if not all(x.get("localDate") for x in plans):
        pending.append("日期待明确，按第几天编排。")
    conflicts, pending = list(dict.fromkeys(conflicts)), list(dict.fromkeys(pending))
    status = "conflict" if conflicts else "draft_needs_verification" if pending else "draft_ready_for_review"
    data = {"schemaVersion": "itinerary-v1", "status": status, "selectedDestination": city,
            "studyDirection": spot.get("studyDirection"), "conditions": conditions, "days": plans,
            "selectedTransportOptionId": choice or None, "transportOption": option, "returnDeadline": transport.get("returnDeadline"),
            "sourceUrls": list(dict.fromkeys([x for x in messages(option.get("sourceUrls")) if source(x)] if option else [])),
            "conflicts": conflicts, "pendingChecks": pending}
    lines = [f"{city}｜逐日研学草案", "建议活动窗口和原定场次供复核，未核实的接驳不填分钟。"]
    for p in plans:
        lines.append(f"\n第 {p['dayIndex']} 天" + (f"｜{p['localDate']}" if p["localDate"] else ""))
        if not p["timeline"]:
            lines.append("未安排场馆。")
        for row in p["timeline"]:
            names = "；".join(x["name"] + (f"（原定 {x['start']}–{x['end']}）" if x["start"] else "") for x in row["activities"])
            lines.append(f"{PERIODS.get(row['period'], row['slotId'])}：{names}")
        windows = [f"{PROTECTED.get(x.get('type'), '休息')} {x['start']}–{x['end']}"
                   for x in p["protectedWindows"] if span(x.get("start"), x.get("end"))]
        if windows:
            lines.append("保留餐休：" + "；".join(windows))
    if conflicts:
        lines += ["\n需处理的冲突：", *("• " + x for x in conflicts)]
    if pending:
        lines += ["\n待核实：", *("• " + x for x in pending)]
    return result(status, "\n".join(lines), data)
