import json
import re


EMPTY = {"", "null", "none", "undefined", "未提供", "未提及"}
DISPLAY_SAFE = str.maketrans("*`<>", "＊｀＜＞")


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


def read_selection(value):
    for _ in range(4):
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError:
                return {}
        elif isinstance(value, dict):
            if "selectedDestination" in value:
                return value
            value = value.get("handoffSelectionJson", value.get("selectionJson"))
        else:
            return {}
    return {}


def line(value):
    if type(value) in (int, float):
        value = str(value)
    if not isinstance(value, str):
        return ""
    value = " ".join(value.split())
    return value.translate(DISPLAY_SAFE) if value.casefold() not in EMPTY else ""


def append_unit(value, unit, alternatives=()):
    value = line(value)
    return f"{value}{unit}" if value and not value.endswith((unit, *alternatives)) else value


def travel_scope(value):
    if type(value) is bool:
        return "含往返交通" if value else "往返交通另计"
    value = re.sub(r"\s+", "", line(value)).casefold().strip("。；，")
    if value in {"true", "含", "包含", "计入", "含往返", "含往返交通", "包含往返交通"}:
        return "含往返交通"
    if value in {"false", "不含", "不包含", "不计入", "不含往返", "不含往返交通", "不包含往返交通", "往返另计", "往返交通另计"}:
        return "往返交通另计"
    return ""


async def main(args: Args) -> Output:
    previous = get_param(args, "replyText")
    previous = previous.strip() if isinstance(previous, str) else ""
    selection = read_selection(get_param(args, "selectionJson"))
    city = line(selection.get("selectedDestination"))
    if selection.get("status") != "selected" or not city:
        return {"replyText": previous or "还没有确认目的地，请先选一座城市。"}

    direction = line(selection.get("studyDirection"))
    conditions = selection.get("conditions")
    conditions = conditions if isinstance(conditions, dict) else {}
    depart_city = line(conditions.get("departCity"))
    date = line(conditions.get("travelDate")) or line(conditions.get("travelDateExact"))
    days = append_unit(conditions.get("tripDays"), "天", ("日",))
    scope = travel_scope(conditions.get("travelTimeIncluded"))
    group = append_unit(conditions.get("groupSize"), "人", ("名", "师生"))
    companions = line(conditions.get("companions"))
    student_stage = line(conditions.get("studentStage"))
    transport = line(conditions.get("transportMode"))
    budget = line(conditions.get("budget"))
    deadline = line(conditions.get("returnBy"))
    preference = conditions.get("preference")
    if isinstance(preference, list):
        preference = "；".join(item for item in map(line, preference) if item)
    else:
        preference = line(preference)
    raw_constraints = conditions.get("hardConstraints")
    additional_constraints = (
        [item for item in map(line, raw_constraints) if item and item not in {budget, deadline}]
        if isinstance(raw_constraints, list) else []
    )
    slots = [
        f"{depart_city}出发" if depart_city else "",
        date,
        f"{days}（{scope}）" if days and scope else (days or scope),
        group,
        companions if companions and companions not in group else "",
        student_stage,
        budget,
        deadline,
        f"交通偏好：{transport}" if transport else "",
    ]
    action = "已记录你填写的目的地" if selection.get("selectionSource") == "manual" else "已选定目的地"
    lines = [f"{action}：{city}"]
    if direction:
        lines.append(f"研学方向：{direction}")
    if any(slots):
        lines.append("出行条件：" + " · ".join(item for item in slots if item))
    if preference:
        lines.append(f"偏好：{preference}")
    if additional_constraints:
        lines.append("其他约束：" + "；".join(dict.fromkeys(additional_constraints)))
    lines.extend([
        "下一步可直接回复：筛选本次研学场馆。",
        "交通、费用和团体接待仍待核实。",
    ])
    return {"replyText": "\n".join(lines)}
