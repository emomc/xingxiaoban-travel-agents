import json
import re
import unicodedata


DAY = 24 * 60
PROTECTED = {
    "breakfast": "早餐",
    "lunch": "午餐",
    "rest": "午休",
    "dinner": "晚餐",
    "sleep": "住宿休息",
}
PERIODS = {"AM": "上午活动", "PM": "下午活动", "EVENING": "晚间活动"}
MEALS = ("breakfast", "lunch", "dinner")


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and "params" in params:
        params = params["params"]
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


def read_object(value, marker, wrappers):
    for _ in range(5):
        if isinstance(value, dict):
            if marker in value:
                return value
            wrapped = next((value[k] for k in wrappers if value.get(k) not in (None, "")), None)
            if wrapped is None:
                return value
            value = wrapped
        elif isinstance(value, str):
            text = value.strip().lstrip("\ufeff").strip()
            fenced = re.fullmatch(r"```(?:json)?\s*([\s\S]*?)\s*```", text, flags=re.I)
            try:
                value = json.loads(fenced.group(1) if fenced else text)
            except (ValueError, TypeError, RecursionError):
                return None
        else:
            return None
    return value if isinstance(value, dict) else None


def minute(value, label):
    text = unicodedata.normalize("NFKC", value).strip() if isinstance(value, str) else ""
    m = re.fullmatch(r"([0-9]{1,2}):([0-9]{2})", text)
    if not m or int(m[1]) > 23 or int(m[2]) > 59:
        raise ValueError(f"{label}的时间格式无效，请使用 HH:mm。")
    return int(m[1]) * 60 + int(m[2])


def clock(value):
    h, m = divmod(value % DAY, 60)
    return f"{h:02d}:{m:02d}"


def overlap(a, b):
    return max(a[0], b[0]) < min(a[1], b[1])


def day_segments(start, end):
    if end <= DAY:
        return [(start, end)]
    return [(start, DAY), (0, end - DAY)]


def protected_windows(rows, day_specific=False, previous_sleep=None, last_day=False):
    if not isinstance(rows, list):
        raise ValueError("作息中没有收到用餐和休息时间。")
    windows, occupied, starts = [], [], {}
    if day_specific and previous_sleep and previous_sleep.get("endDayOffset") == 1:
        wake = minute(previous_sleep["end"], PROTECTED["sleep"])
        if wake:
            occupied.append(("sleep", (0, wake)))
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("有一项用餐或休息时间的格式不正确。")
        kind = str(row.get("type", "")).strip().lower()
        if kind not in PROTECTED:
            raise ValueError("作息中包含无法识别的用餐或休息项目。")
        label = PROTECTED[kind]
        if kind in starts:
            raise ValueError(f"{label}设置了两次，请保留一个时段。")
        start, end = minute(row.get("start"), label), minute(row.get("end"), label)
        offset = row.get("endDayOffset", 0)
        if isinstance(offset, str) and offset.strip() in ("0", "1"):
            offset = int(offset)
        if type(offset) is not int or offset not in (0, 1) or (offset == 1 and kind != "sleep"):
            raise ValueError(f"{label}的跨日设置不正确。只有住宿休息可延续到次日。")
        end += offset * DAY
        if not 0 < end - start < DAY:
            raise ValueError(f"{label}的结束时间必须晚于开始时间；跨夜休息请将结束日期设为次日。")
        segments = day_segments(start, end)
        if day_specific and kind == "sleep":
            segments = [] if last_day else segments[:1]
        for other, span in occupied:
            if any(overlap(segment, span) for segment in segments):
                raise ValueError(f"{label}和{PROTECTED[other]}的时间重叠，请调整。")
        starts[kind] = start
        occupied.extend((kind, segment) for segment in segments)
        window = {"type": kind, "start": clock(start), "end": clock(end), "endDayOffset": offset}
        if kind == "sleep":
            window["appliesTo"] = "overnight_only"
        windows.append(window)

    missing = [PROTECTED[kind] for kind in MEALS if kind not in starts]
    if missing:
        raise ValueError(f"作息缺少{'、'.join(missing)}时间。")
    if not starts["breakfast"] < starts["lunch"] < starts["dinner"]:
        raise ValueError("三餐的时间顺序不正确，请按早餐、午餐、晚餐排列。")
    windows.sort(key=lambda item: item["start"])
    return windows, [span for _, span in occupied]


def subtract_blockers(span, blockers):
    pieces = [span]
    for left, right in sorted(blockers):
        remainder = []
        for start, end in pieces:
            if not overlap((start, end), (left, right)):
                remainder.append((start, end))
            else:
                if start < left:
                    remainder.append((start, left))
                if right < end:
                    remainder.append((right, end))
        pieces = remainder
    return pieces


def activity_windows(rows, occupied):
    if not isinstance(rows, list):
        raise ValueError("作息中没有收到活动时段列表。")
    windows, notes, seen = {}, [], set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("有一项活动时段的格式不正确。")
        period = str(row.get("period", "")).strip().upper()
        if period not in PERIODS or period in seen:
            raise ValueError("上午、下午或晚间活动时段无法识别，或被重复设置。")
        seen.add(period)
        label = PERIODS[period]
        start, end = minute(row.get("start"), label), minute(row.get("end"), label)
        if start >= end or str(row.get("endDayOffset", 0)) != "0":
            raise ValueError(f"{label}的开始和结束应在同一天，结束应晚于开始。")
        choices = subtract_blockers((start, end), occupied)
        if not choices:
            notes.append(f"{label}与用餐或休息时间重合，这一段先留空。")
            continue
        a, b = max(choices, key=lambda span: (span[1] - span[0], -span[0]))
        if (a, b) != (start, end):
            notes.append(f"{label}已调整为 {clock(a)}–{clock(b)}，给用餐和休息留出时间。")
        windows[period] = {"period": period, "start": clock(a), "end": clock(b), "optional": period == "EVENING" or row.get("optional") is True}

    result = [windows[period] for period in PERIODS if period in windows]
    for previous, current in zip(result, result[1:]):
        if previous["end"] > current["start"]:
            raise ValueError(f"{PERIODS[previous['period']]}和{PERIODS[current['period']]}时间重叠或顺序有误。")
    return result, notes


def display_text(value):
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())[:160].translate(str.maketrans("*`<>[]", "＊｀＜＞［］")).rstrip("。！？")


def invalid(message):
    return {
        "routineJson": json.dumps({"status": "invalid_routine", "errors": [message]}, ensure_ascii=False),
        "routineText": f"这份作息需要调整：{message}",
        "routineStatus": "invalid_routine",
    }


def revise_windows(draft, patch, trip_days):
    if patch is None:
        raise ValueError("没有读取到可应用的修改，请重新填写。")
    questions = patch.get("questions")
    if isinstance(questions, list):
        questions = [display_text(item) for item in questions]
        questions = [item for item in questions if item]
        if questions:
            raise ValueError("；".join(questions[:2]))
    rows = patch.get("patches")
    if not isinstance(rows, list) or not rows or len(rows) > 30:
        raise ValueError("请填写要调整的日期、用餐或休息类型和起止时间。")
    if isinstance(trip_days, str) and trip_days.strip().isdigit():
        trip_days = int(trip_days)
    if type(trip_days) is not int or not 1 <= trip_days <= 30:
        raise ValueError("请先确定行程天数，再修改作息。")

    old_protected, _ = protected_windows(draft.get("protectedWindows"))
    old_base = {row["type"]: row for row in old_protected}
    new_base = dict(old_base)
    override_types = {}
    for item in draft.get("dayOverrides") or []:
        if not isinstance(item, dict) or type(item.get("dayIndex")) is not int or not 1 <= item["dayIndex"] <= trip_days:
            raise ValueError("原来的单日作息无法读取，请先确认原作息。")
        day = item["dayIndex"]
        protected, _ = protected_windows(item.get("protectedWindows"), day_specific=True,
                                         last_day=day == trip_days)
        types = item.get("changedTypes")
        explicit = set(types) if isinstance(types, list) and all(isinstance(k, str) for k in types) else None
        override_types[day] = {row["type"]: row for row in protected
                               if (row["type"] in explicit if explicit is not None else old_base.get(row["type"]) != row)}
    seen, touches = set(), {}
    for item in rows:
        if not isinstance(item, dict):
            raise ValueError("有一项修改无法读取。")
        day = item.get("dayIndex")
        kind = item.get("type")
        if day is not None and (type(day) is not int or not 1 <= day <= trip_days):
            raise ValueError(f"修改超出这次 {trip_days} 天行程，请核对日期。")
        if not isinstance(kind, str) or kind not in PROTECTED or (day, kind) in seen:
            raise ValueError("有一项作息类型无效，或同一个时段改了两次。")
        if kind == "sleep" and (trip_days == 1 or day == trip_days):
            raise ValueError("当天未安排住宿夜，请核对想修改的是哪一晚。")
        seen.add((day, kind))
        touched = touches.setdefault(day, [])
        touched.append(kind)
        raw_window = {"type": kind, "start": item.get("start"), "end": item.get("end"),
                      "endDayOffset": item.get("endDayOffset", 0)}
        if day is None:
            new_base[kind] = raw_window
        else:
            override_types.setdefault(day, {})[kind] = raw_window

    proposed = draft.get("activityTemplate", draft.get("proposedActivityWindows"))
    base_windows, occupied = protected_windows(list(new_base.values()))
    base_activities, _ = activity_windows(proposed, occupied)
    merged = {row["type"]: row for row in base_windows}
    overrides = []
    previous_sleep = None
    for day in range(1, trip_days + 1):
        edits = override_types.get(day, {})
        all_windows = dict(merged, **edits)
        try:
            windows, blocked = protected_windows(list(all_windows.values()), day_specific=True,
                                                 previous_sleep=previous_sleep, last_day=day == trip_days)
            activities, _ = activity_windows(proposed, blocked)
        except ValueError as error:
            raise ValueError(f"第 {day} 天：{error}") from error
        if edits or activities != base_activities:
            overrides.append({"dayIndex": day, "protectedWindows": windows,
                              "proposedActivityWindows": activities, "changedTypes": list(edits)})
        previous_sleep = next((row for row in windows if row["type"] == "sleep"), None)
    return base_windows, base_activities, overrides, touches


async def main(args: Args) -> Output:
    raw = get_param(args, "routineRaw")
    if raw is None or raw == "":
        raw = get_param(args, "finalContent") or get_param(args, "output")
    draft = read_object(raw, "protectedWindows", ("finalContent", "output", "routineJson"))
    if draft is None:
        return invalid("没有读到完整的作息数据，请重新生成作息建议。")

    demand = read_object(get_param(args, "demandJson"), "conditions", ("demandJson",))
    conditions = demand.get("conditions") if isinstance(demand, dict) else None
    if not isinstance(conditions, dict):
        return invalid("没有收到整理后的出行条件，请先确认出行需求。")

    override_days = []
    touches = {}
    try:
        protected, occupied = protected_windows(draft.get("protectedWindows"))
        activity_template, _ = activity_windows(draft.get("activityTemplate", draft.get("proposedActivityWindows")), [])
        activities, adjustments = activity_windows(activity_template, occupied)
        patch_raw = get_param(args, "routinePatchRaw")
        if patch_raw is not None:
            patch = read_object(patch_raw, "patches", ("finalContent", "output", "data"))
            protected, activities, override_days, touches = revise_windows(draft, patch, conditions.get("tripDays"))
    except ValueError as error:
        return invalid(str(error))

    kinds = {row["type"] for row in protected}
    pending = []
    if "rest" not in kinds:
        pending.append("这份草案未设午休，请确认是否需要保留午休。")
    if "sleep" not in kinds and conditions.get("tripDays") not in (1, "1"):
        pending.append("如需住宿，建议 21:30–次日 07:00 休息；住宿日期待确认。")
    included = conditions.get("travelTimeIncluded")
    if included is True or included == "包含":
        pending.append("行程包含往返，首日到达和末日离开时间待交通确认。")
    elif included is not False and included != "不包含":
        pending.append("天数是否包含往返待确认。")
    return_by = display_text(conditions.get("returnBy"))
    if return_by:
        pending.append(f"返校要求：{return_by}。末日活动需预留返程和到校接驳时间。")

    note = "这是一份可修改的团队作息建议。活动时段是建议空档，实际可用时间需结合交通与开放安排。"
    city = display_text(demand.get("selectedDestination"))
    lines = [f"{city} · 师生团队作息建议" if city else "师生团队作息建议", "以下为目的地当地时间。", "", "吃饭与休息"]
    for row in protected:
        end_prefix = "次日 " if row["endDayOffset"] else ""
        extra = "（仅住宿夜）" if row["type"] == "sleep" else ""
        lines.append(f"{row['start']}–{end_prefix}{row['end']}  {PROTECTED[row['type']]}{extra}")
    lines += ["", "可安排活动的建议时段"]
    for row in activities:
        extra = "（可选）" if row["optional"] else ""
        lines.append(f"{row['start']}–{row['end']}  {PERIODS[row['period']]}{extra}")
    if not activities:
        lines.append("当前未留出活动时段，可以修改作息后再安排。")
    if touches:
        lines.extend(["", "本轮修改"])
        changed_days = {row["dayIndex"]: row for row in override_days}
        for day, kinds in sorted(touches.items(), key=lambda item: item[0] or 0):
            row_set = protected if day is None else changed_days[day]["protectedWindows"]
            title = "每日通用" if day is None else f"第 {day} 天"
            windows = [
                f"{PROTECTED[row['type']]} {row['start']}–{'次日 ' if row['endDayOffset'] else ''}{row['end']}"
                for row in row_set if row["type"] in kinds
            ]
            lines.append(f"{title}：{'；'.join(windows)}")
            if day is not None:
                activity = changed_days[day]["proposedActivityWindows"]
                labels = [f"{PERIODS[row['period']]} {row['start']}–{row['end']}" for row in activity]
                lines.append("活动时段：" + ("；".join(labels) or "未留出活动时段"))

    preference = display_text(conditions.get("preference"))
    if preference:
        lines.extend(["", f"已记录的要求：{preference}。请核对是否已体现在作息里。"])
    if adjustments or pending:
        lines.extend(["", "需要留意", *(f"· {item}" for item in adjustments + pending)])
    lines.extend(["", note])

    routine = {
        "schemaVersion": "routine-v1",
        "basis": "team_template",
        "timeBasis": "destination_local",
        "confirmed": False,
        "protectedWindows": protected,
        "proposedActivityWindows": activities,
        "activityTemplate": activity_template,
        "dayOverrides": override_days,
        "evidenceIds": [],
        "pendingChecks": pending,
        "adjustments": adjustments,
        "userFacingNote": note,
    }
    return {
        "routineJson": json.dumps(routine, ensure_ascii=False),
        "routineText": "\n".join(lines),
        "routineStatus": "ready",
    }
