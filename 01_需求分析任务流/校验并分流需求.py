import json
import re
from datetime import date


TEXT_FIELDS = (
    "departCity", "destination", "travelDate", "travelDateExact",
    "companions", "budget", "tripType", "transportMode", "returnBy",
    "studyDirection", "studentStage",
)
CONDITION_FIELDS = (
    "departCity", "travelDate", "travelDateExact", "tripDays",
    "travelTimeIncluded", "companions", "groupSize", "studentStage",
    "budget", "budgetLimit", "budgetBasis", "preference", "tripType",
    "transportMode", "returnBy", "hardConstraints",
)
UNDECIDED = {
    "未定", "还没定", "还未确定", "没有确定", "没想好", "待定", "目的地未定",
    "目的地还没定", "目的地还没确定", "目的地没想好", "请帮我比较几个城市",
}


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and "params" in params:
        params = params["params"]
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


def as_object(value):
    for _ in range(3):
        if isinstance(value, str):
            cleaned = value.strip()
            fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", cleaned, re.I | re.S)
            value = json.loads(fenced.group(1) if fenced else cleaned)
        if isinstance(value, dict):
            if set(value) == {"requirementsJson"}:
                value = value["requirementsJson"]
                continue
            keys = set(TEXT_FIELDS) | {
                "tripDays", "groupSize", "travelTimeIncluded", "destinationIntent",
                "budgetLimit", "budgetBasis", "preference", "hardConstraints",
            }
            return value if keys.intersection(value) else None
        return None
    return None


def clean_text(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value if value and value.lower() not in {"null", "none", "undefined"} else None


def positive_int(value, unit):
    if type(value) is int:
        return value if value > 0 else None
    if isinstance(value, str):
        match = re.fullmatch(r"([0-9]{1,7})\s*" + unit + r"?", value.strip())
        if match and int(match.group(1)) > 0:
            return int(match.group(1))
    return None


def inclusion(value):
    if type(value) is bool:
        return value
    value = clean_text(value)
    if value is None:
        return None
    value = value.lower().strip("。！？.!?")
    if value in {
        "false", "否", "不包含", "不含", "不包括", "不含往返", "不含往返交通",
        "不含往返交通时间", "不包含往返", "不包含往返交通", "不包含往返交通时间",
        "往返另计", "交通另算", "往返另算", "只算游玩",
    }:
        return False
    if value in {
        "true", "是", "包含", "含", "包括", "含往返", "含往返交通",
        "含往返交通时间", "包含往返", "包含往返交通", "包含往返交通时间",
        "往返算在内",
    }:
        return True
    return None


def string_list(value):
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    return list(dict.fromkeys(v for item in value if (v := clean_text(item))))


def valid_exact(value):
    if not value or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        return None
    try:
        date.fromisoformat(value)
    except ValueError:
        return None
    return value


def positive_number(value):
    if type(value) is int:
        return value if value >= 0 else None
    if type(value) is float:
        return value if 0 <= value < float("inf") else None
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,2})?", value.strip()):
        value = value.strip()
        return float(value) if "." in value else int(value)
    return None


def serialize(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def failure():
    return {
        "status": "invalid_output",
        "requirementsJson": "",
        "replyText": "这次没能整理好出行条件，请再发一次你的出行需求。",
        "nextStage": "",
        "selectionJson": "",
    }


async def main(args: Args) -> Output:
    try:
        raw = as_object(get_param(args, "rawRequirements"))
    except (TypeError, ValueError, RecursionError):
        return failure()
    if raw is None:
        return failure()

    req = {name: clean_text(raw.get(name)) for name in TEXT_FIELDS}
    req["travelDateExact"] = valid_exact(req["travelDateExact"])
    req["tripDays"] = positive_int(raw.get("tripDays"), "天")
    req["groupSize"] = positive_int(raw.get("groupSize"), "人")
    req["travelTimeIncluded"] = inclusion(raw.get("travelTimeIncluded"))
    if req["travelTimeIncluded"] is None:
        req["travelTimeIncluded"] = inclusion(get_param(args, "travelTimeReply"))
    req["budgetLimit"] = positive_number(raw.get("budgetLimit")) if req["budget"] else None
    basis = raw.get("budgetBasis")
    req["budgetBasis"] = basis if req["budget"] and basis in ("per_person", "group_total") else None
    req["preference"] = string_list(raw.get("preference"))
    req["hardConstraints"] = string_list(raw.get("hardConstraints"))
    req["handoff"] = None

    destination = (req["destination"] or "").strip("。！？.!?")
    if raw.get("destinationIntent") == "undecided" or destination in UNDECIDED:
        req["destination"] = None
        req["destinationIntent"] = "undecided"
    elif destination:
        req["destination"] = destination
        req["destinationIntent"] = "confirmed"
    else:
        req["destinationIntent"] = None

    questions = []
    if not req["departCity"]:
        questions.append("你从哪里出发？")
    if req["destinationIntent"] is None:
        questions.append("想去哪个城市？如果还没定，也可以告诉我。")
    if not (req["travelDate"] or req["travelDateExact"]):
        questions.append("打算什么时候出发？")
    if req["tripDays"] is None:
        questions.append("这次计划几天？")
    elif req["travelTimeIncluded"] is None:
        questions.append(f"你说的 {req['tripDays']} 天包含往返交通时间吗？")
    req["questions"] = questions[:2]
    req["nextStage"] = ""
    selection = ""

    if questions:
        req["status"] = "needs_clarification"
        reply = "\n".join(req["questions"])
    else:
        req["status"] = "ready"
        when = req["travelDate"] or req["travelDateExact"]
        days = req["tripDays"]
        from_city = req["departCity"]
        travel_window = (
            f"全程 {days} 天，含往返交通"
            if req["travelTimeIncluded"]
            else f"游玩 {days} 天，往返交通另计"
        )
        if req["destinationIntent"] == "undecided":
            req["nextStage"] = "destination_comparison"
            reply = f"已整理：{when}从{from_city}出发，{travel_window}。目的地还没定，可以开始比较候选城市。"
        else:
            req["nextStage"] = "attraction_selection"
            destination = req["destination"]
            reply = f"已整理：{when}从{from_city}出发去{destination}，{travel_window}。可以开始筛选当地的研学点。"
            selection = serialize({
                "status": "selected",
                "selectedDestination": destination,
                "studyDirection": req["studyDirection"],
                "selectionSource": "requirements",
                "conditions": {name: req[name] for name in CONDITION_FIELDS},
            })
        if req["budget"]:
            reply += f"\n预算：{req['budget'].rstrip('。')}。"
        if req["returnBy"]:
            reply += f"\n返校要求：{req['returnBy'].rstrip('。')}。"

    return {
        "status": req["status"],
        "requirementsJson": serialize(req),
        "replyText": reply,
        "nextStage": req["nextStage"],
        "selectionJson": selection,
    }
