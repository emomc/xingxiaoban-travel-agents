import json
import re


MERGE_VERSION = "merge-v8"
DIRECTIONS = {"历史与民族文化", "红色教育", "工业文明", "生态与地域文化", "综合比较"}
CONDITION_FIELDS = (
    "departCity", "travelDate", "tripDays", "travelTimeIncluded",
    "groupSize", "budget", "returnBy", "preference",
)


def get_param(args, name, fallback=None):
    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)

    def read(key):
        return params.get(key) if isinstance(params, dict) else getattr(params, key, None)

    value = read(name)
    if fallback is not None and (value is None or value == ""):
        return read(fallback)
    return value


def as_text(value):
    if isinstance(value, str):
        value = " ".join(value.split())
        return "" if value in {"null", "undefined"} else value
    return str(value) if type(value) is int else ""


def city_key(value):
    value = re.sub(r"\s+", "", value)
    return value[:-1] if value.endswith("市") else value


def valid_direction(direction):
    if direction in DIRECTIONS:
        return True
    category, separator, focus = direction.partition("｜")
    return bool(separator and category in DIRECTIONS - {"综合比较"} and re.fullmatch(r"[\u4e00-\u9fff、·]{2,16}", focus))


def chosen_topic(value):
    topic = as_text(value) if isinstance(value, str) else ""
    return topic if topic != "自己填写" and any(char.isalnum() for char in topic) else ""


def read_batch(raw):
    # Allow the model's text output, including an optional JSON code fence.
    for _ in range(2):
        if not isinstance(raw, str):
            break
        raw = raw.strip()
        fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", raw, flags=re.S | re.I)
        try:
            raw = json.loads(fenced.group(1) if fenced else raw)
        except (ValueError, TypeError):
            return []
    items = raw.get("candidates") if isinstance(raw, dict) else None
    if not isinstance(items, list):
        return []

    valid = []
    seen = set()
    for item in items[:6]:
        if not isinstance(item, dict):
            continue
        city = as_text(item.get("city"))
        angle = as_text(item.get("studyAngle"))
        key = city_key(city)
        if not re.fullmatch(r"[\u4e00-\u9fff·]{2,20}", city) or not angle or key in seen or key in {"自己填写", "暂不选"}:
            continue
        if re.search(r"[0-9０-９]|小时|公里|人均|免费|准时返校", angle):
            continue
        seen.add(key)
        valid.append((key, city, angle[:65]))
        if len(valid) == 3:
            break
    return valid


def display(value):
    return as_text(value).translate(str.maketrans("|<>[]`*", "｜＜＞［］｀＊"))


def duration_summary(conditions):
    days = conditions["tripDays"]
    if days.isdigit():
        days += "天"
    included = conditions["travelTimeIncluded"]
    if included is True or as_text(included).lower() in {"包含", "含往返", "true"}:
        return days + "（含往返）"
    if included is False or as_text(included).lower() in {"不包含", "不含往返", "false"}:
        return days + "（往返另计）"
    return days + "（往返是否计入待确认）"


def result(status, conditions, direction, candidates, reply, direction_inputs=None):
    data = {
        "mergeVersion": MERGE_VERSION,
        "status": status,
        "studyDirection": direction,
        "conditions": conditions,
        "candidates": candidates,
    }
    if direction_inputs is not None:
        data["directionInputs"] = direction_inputs
    city_options = []
    if status == "ready":
        city_options = [{"text": row["city"]} for row in candidates] + [{"text": "自己填写"}]
    return {
        "status": status,
        "comparisonJson": json.dumps(data, ensure_ascii=False),
        "comparisonText": reply,
        "cityOptions": city_options,
    }


async def main(args: Args) -> Output:
    conditions = {name: as_text(get_param(args, name)) for name in CONDITION_FIELDS}
    inclusion = get_param(args, "travelTimeIncluded")
    if isinstance(inclusion, bool):
        conditions["travelTimeIncluded"] = inclusion
    raw_direction = get_param(args, "studyDirection")
    raw_platform_direction = get_param(args, "USER_INTERRUPTER_INPUT")
    direction = chosen_topic(raw_direction)
    platform_direction = as_text(raw_platform_direction)
    if not direction and valid_direction(platform_direction):
        direction = platform_direction

    if not conditions["departCity"] or not conditions["tripDays"]:
        return result("missing_conditions", conditions, direction, [], "请补充出发城市和计划出行天数，再开始比选。")
    if not direction:
        inputs = {}
        for name, value in (("studyDirection", raw_direction), ("USER_INTERRUPTER_INPUT", raw_platform_direction)):
            if isinstance(value, str):
                inputs[name] = "text" if as_text(value) else "empty"
            else:
                inputs[name] = "missing" if value is None else type(value).__name__
        return result("missing_direction", conditions, direction, [], "这轮没有收到研学方向。请重新选择，或点「自己填写」后输入主题。", inputs)

    pool = {}
    sources = (
        ("themeCandidates", "finalContent", "研学价值优先"),
        ("logisticsCandidates", "finalContent_1", "组织便利优先"),
    )
    for input_name, platform_name, label in sources:
        raw = get_param(args, input_name, platform_name)
        for rank, (key, city, angle) in enumerate(read_batch(raw)):
            row = pool.setdefault(key, {"city": city, "angles": [], "sources": [], "points": 0})
            if city.endswith("市"):
                row["city"] = city
            if angle not in row["angles"]:
                row["angles"].append(angle)
            row["sources"].append(label)
            row["points"] += 3 - rank

    candidates = sorted(pool.values(), key=lambda row: (-row["points"], -len(row["sources"])))[:3]
    if not candidates:
        return result("insufficient", conditions, direction, [], "这次没有得到可比较的候选城市，请重试一次，或补充你愿意考虑的出行范围。")

    headline = [display(conditions["departCity"]) + "出发"]
    if conditions["travelDate"]:
        headline.append(display(conditions["travelDate"]))
    headline.append(display(duration_summary(conditions)))
    if conditions["groupSize"]:
        size = conditions["groupSize"]
        headline.append(display(size) + ("人" if size.isdigit() else ""))
    lines = ["研学目的地初筛", " · ".join(headline)]
    limits = [label + "：" + display(conditions[name])
              for name, label in (("budget", "预算"), ("returnBy", "返校")) if conditions[name]]
    if limits:
        lines.append(" · ".join(limits))
    label = direction.split("｜", 1)[-1] if valid_direction(direction) else direction
    lines.append("研学方向：" + display(label))
    if conditions["preference"]:
        lines.append("其他要求：" + display(conditions["preference"]))
    for idx, row in enumerate(candidates, 1):
        is_local = city_key(row["city"]) == city_key(conditions["departCity"])
        angle = display(row["angles"][0]).rstrip("。；;！!")
        location = "同城" if is_local else "跨城"
        lines.extend(["", f"{idx}）{row['city']} · {location}", angle + "。"])
    lines.extend(["", "往返交通、团体费用和预约仍待核实。"])
    if len(candidates) < 2:
        lines.append("目前只有一座候选城市。可以补充可接受的出行范围，再比较一次。")
        return result("insufficient", conditions, direction, candidates, "\n".join(lines))

    return result("ready", conditions, direction, candidates, "\n".join(lines))
