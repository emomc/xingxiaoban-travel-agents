import json
import re
import unicodedata
from datetime import date, timedelta


PERIODS = {"AM": "上午", "PM": "下午", "EVENING": "晚上"}
WEEKDAYS = dict(zip("一二三四五六日天", (0, 1, 2, 3, 4, 5, 6, 6)))
WEEKDAY_RE = re.compile(r"(?:周|星期|礼拜)\s*([一二三四五六日天])")
WEEK_SHIFT_RE = re.compile(r"(?:下下|下|上上|上)\s*(?:周|星期|礼拜)")
DATE_RE = re.compile(r"(?<![0-9])([0-9]{4})(?:年|[-/.])([0-9]{1,2})(?:月|[-/.])([0-9]{1,2})(?:日|号)?(?![0-9])")
TIME_RE = re.compile(
    r"(?<![0-9])(凌晨|早上|上午|中午|下午|傍晚|晚上|夜间|午夜)?\s*([0-9]{1,2})"
    r"(?::([0-9]{2})(?![0-9])|[点时](?:\s*([0-9]{1,2})(?:分)?|\s*(半))?)"
)
MAX_DAYS = 30


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and "params" in params:
        params = params["params"]
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


def object_value(value, marker, wrapper):
    for _ in range(4):
        if isinstance(value, dict):
            if marker in value or wrapper not in value:
                return value
            value = value[wrapper]
        elif isinstance(value, str):
            try:
                value = json.loads(value.strip().lstrip("\ufeff"))
            except (ValueError, TypeError, RecursionError):
                return None
        else:
            return None
    return value if isinstance(value, dict) else None


def text(value):
    return value.strip() if isinstance(value, str) else ""


def included_value(value):
    if type(value) is bool:
        return value
    value = text(value).lower()
    if value in {"true", "包含", "含往返", "包含往返"}:
        return True
    if value in {"false", "不包含", "不含往返", "往返另计"}:
        return False
    return None


def date_from_match(match):
    if match:
        try:
            return date(*(int(part) for part in match.groups()))
        except ValueError:
            pass
    return None


def deadline_minute(value):
    matches = list(TIME_RE.finditer(value))
    if len(matches) != 1:
        return None
    part, hour_text, colon_min, unit_min, half = matches[0].groups()
    hour = int(hour_text)
    minute = 30 if half else int(colon_min or unit_min or "0")
    if hour > 23 or minute > 59:
        return None
    if part in {"下午", "傍晚", "晚上", "夜间"} and 1 <= hour < 12:
        hour += 12
    elif part in {"凌晨", "午夜"} and hour == 12:
        hour = 0
    elif part in {"凌晨", "早上", "上午", "午夜"} and hour >= 12:
        return None
    elif part == "中午" and hour not in (11, 12, 13):
        return None
    elif not part and 1 <= hour <= 12 and not (colon_min and len(hour_text) == 2):
        return None
    return hour * 60 + minute


def return_cutoff(conditions, first_date, days, included):
    if included is not True:
        return None
    raw = unicodedata.normalize("NFKC", text(conditions.get("returnBy")))
    if re.search(r"不早于|之后|以后", raw):
        return None
    limit = deadline_minute(raw)
    if limit is None:
        return None

    date_parts = list(DATE_RE.finditer(raw))
    weekdays = {WEEKDAYS[item] for item in WEEKDAY_RE.findall(raw)}
    relative = re.search(r"第\s*([0-9]{1,2}|[一二三四五六七八九十])\s*天", raw)
    if date_parts:
        cutoff_date = date_from_match(date_parts[0]) if len(date_parts) == 1 else None
        if not first_date or not cutoff_date:
            return None
        index = (cutoff_date - first_date).days + 1
        if weekdays and weekdays != {cutoff_date.weekday()}:
            return None
        basis = "explicit_date"
    elif relative and not weekdays:
        token = relative[1]
        index = int(token) if token.isdigit() else "〇一二三四五六七八九十".index(token)
        if index < 1:
            return None
        basis = "explicit_day"
    elif weekdays:
        if len(weekdays) != 1:
            return None
        weekday = next(iter(weekdays))
        travel_date = text(conditions.get("travelDate"))
        shift = WEEK_SHIFT_RE.search(raw)
        if shift:
            departure_shift = WEEK_SHIFT_RE.search(travel_date)
            if not departure_shift or re.sub(r"\s+", "", departure_shift[0]) != re.sub(r"\s+", "", shift[0]):
                return None
        start_weekdays = {WEEKDAYS[item] for item in WEEKDAY_RE.findall(travel_date)}
        if first_date or len(start_weekdays) == 1:
            start_weekday = first_date.weekday() if first_date else next(iter(start_weekdays))
            matches = [i for i in range(1, days + 1) if (start_weekday + i - 1) % 7 == weekday]
            if len(matches) != 1:
                return None
            index, basis = matches[0], "weekday_in_trip"
        elif days == 2 and weekday == 6 and "周末" in travel_date:
            index, basis = 2, "relative_weekend"
        else:
            return None
    elif re.search(r"[0-9]{1,2}月|[0-9]{1,2}[日号]|明天|后天|次日", raw):
        return None
    else:
        index, basis = days, "return_day"

    return {"dayIndex": index, "minute": limit, "basis": basis} if index <= days else None


def minute(value):
    match = re.fullmatch(r"([01][0-9]|2[0-3]):([0-5][0-9])", text(value))
    if not match:
        raise ValueError("作息里有无法识别的时间，请先重新校验作息。")
    return int(match[1]) * 60 + int(match[2])


def clock(value):
    hour, minute_value = divmod(value, 60)
    return f"{hour:02d}:{minute_value:02d}"


def routine_windows(routine):
    protected = routine.get("protectedWindows")
    proposed = routine.get("proposedActivityWindows")
    if not isinstance(protected, list) or not isinstance(proposed, list):
        raise ValueError("没有收到校验后的作息，请先完成作息确认。")
    if not all(isinstance(row, dict) for row in protected):
        raise ValueError("用餐或休息时段需要重新校验。")

    by_period = {}
    for row in proposed:
        if not isinstance(row, dict):
            raise ValueError("活动时段需要重新校验。")
        period = text(row.get("period"))
        start, end = minute(row.get("start")), minute(row.get("end"))
        if period not in PERIODS or period in by_period or start >= end:
            raise ValueError("活动时段重复或时间有误，请先重新校验作息。")
        by_period[period] = (start, end, period == "EVENING" or row.get("optional") is True)
    return protected, by_period


def build_slot(day_index, period, proposed, pending_transport, cutoff):
    slot = {
        "slotId": f"D{day_index:02d}-{period}",
        "period": period,
        "start": None,
        "end": None,
        "availableStart": None,
        "availableEnd": None,
        "availabilityStatus": "not_in_template",
        "optional": period == "EVENING",
        "askCount": False,
        "requestedCount": None,
    }
    if proposed is None:
        return slot
    start, end, optional = proposed
    slot.update(start=clock(start), end=clock(end), optional=optional)
    if cutoff and (day_index > cutoff["dayIndex"] or (day_index == cutoff["dayIndex"] and start >= cutoff["minute"])):
        slot["availabilityStatus"] = "closed_for_return"
        return slot
    if cutoff and day_index == cutoff["dayIndex"] and end > cutoff["minute"]:
        slot["end"] = clock(cutoff["minute"])
    slot.update(availabilityStatus="pending_transport" if pending_transport else "template_only", askCount=True)
    return slot


def question(days):
    available = {slot["period"] for day in days for slot in day["slots"] if slot["askCount"]}
    if not available:
        return "目前没有可询问的活动时段。请检查返校截止或修改作息后再安排景点。"
    counts = {"AM": 1, "PM": 2, "EVENING": 0}
    sample = "，".join(f"{label} {counts[key]} 个" for key, label in PERIODS.items() if key in available)
    lines = ["按刚确认的作息，你希望每天各时段去几个景点？", f"例如「{sample}」。不安排的时段填 0。"]
    if len(days) > 1:
        lines.append("有哪一天不同，可以直接写第几天、哪个时段、想去几个。也可以一起说片区或活动偏好。")
    if len(days) <= 4:
        for day in days:
            active = [PERIODS[slot["period"]] for slot in day["slots"] if slot["askCount"]]
            closed = [PERIODS[slot["period"]] for slot in day["slots"] if slot["availabilityStatus"] == "closed_for_return"]
            line = f"第 {day['dayIndex']} 天：" + ("、".join(active) + "可先填写意向" if active else "不安排景点")
            if closed:
                line += "；" + "、".join(closed) + "留给返程"
            lines.append(line + "。")
    else:
        affected = [str(day["dayIndex"]) for day in days if any(slot["availabilityStatus"] == "closed_for_return" for slot in day["slots"])]
        if affected:
            shown = "、".join(affected[:4])
            lines.append(f"第 {shown} 天{'等日期' if len(affected) > 4 else ''}有时段需留给返程。")
    if any(slot["availabilityStatus"] == "pending_transport" for day in days for slot in day["slots"]):
        lines.append("往返时段还待交通确认，这里先收集想去几个景点。")
    return "\n".join(lines)


def failure(message):
    return {
        "daySlotsJson": json.dumps({"days": [], "errors": [message]}, ensure_ascii=False),
        "confirmedRoutineJson": "",
        "slotQuestionText": message,
        "slotsStatus": "invalid_input",
    }


async def main(args: Args) -> Output:
    demand = object_value(get_param(args, "demandJson"), "conditions", "demandJson")
    routine = object_value(get_param(args, "routineJson"), "protectedWindows", "routineJson")
    conditions = demand.get("conditions") if isinstance(demand, dict) else None
    if not isinstance(conditions, dict) or not isinstance(routine, dict):
        return failure("没有收到出行需求或作息，请先完成作息确认。")

    count = conditions.get("tripDays")
    if isinstance(count, str) and re.fullmatch(r"[0-9]{1,3}", count.strip()):
        count = int(count)
    if type(count) is not int or not 1 <= count <= MAX_DAYS:
        return failure(f"请先确认 1 至 {MAX_DAYS} 天的行程天数；更长行程可分段安排。")

    included = included_value(conditions.get("travelTimeIncluded"))
    first_date = date_from_match(DATE_RE.fullmatch(text(conditions.get("travelDateExact")))) if included is True else None
    cutoff = return_cutoff(conditions, first_date, count, included)
    overrides = {}
    days = []
    try:
        common = routine_windows(routine)
        rows = routine.get("dayOverrides", [])
        if not isinstance(rows, list):
            raise ValueError("单日作息修改需要重新校验。")
        for row in rows:
            index = row.get("dayIndex") if isinstance(row, dict) else None
            if type(index) is not int or not 1 <= index <= count or index in overrides:
                raise ValueError("单日作息修改的天数无效或重复。")
            overrides[index] = routine_windows(row)

        for index in range(1, count + 1):
            protected, proposed = overrides.get(index, common)
            needs_transport = included is not False and index in (1, count)
            if cutoff and index == cutoff["dayIndex"]:
                needs_transport = True
            local_date = (first_date + timedelta(days=index - 1)).isoformat() if first_date else None
            sleep = next((row for row in protected if row.get("type") == "sleep"), None)
            overnight = dict(sleep, appliesTo="overnight_only", availabilityStatus="conditional_overnight") if sleep and index < count else None
            days.append({
                "dayIndex": index,
                "localDate": local_date,
                "protectedWindows": [row for row in protected if row.get("type") != "sleep"],
                "overnightWindow": overnight,
                "slots": [build_slot(index, period, proposed.get(period), needs_transport, cutoff) for period in PERIODS],
            })
    except OverflowError:
        return failure("行程日期超出可安排范围，请检查出行日期和天数。")
    except ValueError as error:
        return failure(str(error))

    has_slots = any(slot["askCount"] for day in days for slot in day["slots"])
    status = "ready" if has_slots else "no_available_slots"
    plan = {
        "schemaVersion": "day-slots-v1",
        "selectedDestination": demand.get("selectedDestination"),
        "studyDirection": demand.get("studyDirection"),
        "tripDays": count,
        "travelDate": conditions.get("travelDate"),
        "travelDateExact": conditions.get("travelDateExact"),
        "travelTimeIncluded": included,
        "returnBy": conditions.get("returnBy"),
        "returnCutoff": {"dayIndex": cutoff["dayIndex"], "time": clock(cutoff["minute"]), "basis": cutoff["basis"]} if cutoff else None,
        "days": days,
    }
    accepted = dict(routine, confirmed=True)
    return {
        "daySlotsJson": json.dumps(plan, ensure_ascii=False),
        "confirmedRoutineJson": json.dumps(accepted, ensure_ascii=False),
        "slotQuestionText": question(days),
        "slotsStatus": status,
    }
