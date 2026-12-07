import json
import re
from datetime import date
from unicodedata import normalize


FIELDS = (
    "departCity", "travelDate", "tripDays", "travelTimeIncluded",
    "groupSize", "budget", "returnBy", "preference",
)
EMPTY = {"", "null", "undefined", "none", "待定", "未提供", "未提及", "不确定"}
NUMBERS = dict(zip("零一二三四五六七八九", range(10)), 两=2, 〇=0)


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)

    def read(key):
        return params.get(key) if isinstance(params, dict) else getattr(params, key, None)

    value = read(name)
    return read("@" + name) if value is None or value == "" else value


def text(value):
    if not isinstance(value, str):
        return ""
    value = " ".join(value.split())
    return "" if value.casefold() in EMPTY else value


def parse_requirements(raw):
    for _ in range(5):
        if isinstance(raw, str):
            try:
                raw = json.loads(raw)
            except (TypeError, ValueError):
                return {}
        elif isinstance(raw, dict):
            if "requirementsJson" not in raw:
                return raw if raw.get("status") != "invalid_output" else {}
            raw = raw["requirementsJson"]
        else:
            return {}
    return {}


def count(value, unit):
    if type(value) is int:
        return value if 0 < value <= 999999 else None
    token = normalize("NFKC", text(value))
    token = re.sub(r"\s+", "", token)
    token = re.sub(unit + r"$", "", token)
    if re.fullmatch(r"[0-9]{1,6}", token):
        result = int(token)
    elif token in NUMBERS:
        result = NUMBERS[token]
    elif re.fullmatch(r"[一二两三四五六七八九]?十[一二三四五六七八九]?", token):
        tens, _, ones = token.partition("十")
        result = NUMBERS.get(tens, 1) * 10 + NUMBERS.get(ones, 0)
    else:
        return None
    return result or None


def included(value):
    if type(value) is bool:
        return value
    token = re.sub(r"\s+", "", text(value).casefold()).rstrip("。！!，,")
    if token in {"true", "包含", "含", "计入", "包括", "含往返", "包含往返", "包含往返交通", "往返计入"}:
        return True
    if token in {"false", "不包含", "不含", "不计入", "不包括", "不含往返", "不包含往返", "不包含往返交通", "往返另计", "只算游玩"}:
        return False
    return None


def list_text(value):
    if isinstance(value, list):
        return list(dict.fromkeys(part for item in value if (part := text(item))))
    return [part] if (part := text(value)) else []


def exact_date(value):
    value = normalize("NFKC", text(value))
    match = re.fullmatch(r"(\d{4})(?:-|年)(\d{1,2})(?:-|月)(\d{1,2})(?:日|号)?", value)
    if not match:
        return ""
    try:
        return date(*(int(part) for part in match.groups())).isoformat()
    except ValueError:
        return ""


async def main(args: Args) -> Output:
    upstream = parse_requirements(get_param(args, "requirementsJson"))

    def choose(name, convert=text):
        first = convert(upstream.get(name))
        return first if first is not None and first != "" else convert(get_param(args, name))

    upstream_date = text(upstream.get("travelDate"))
    upstream_exact = exact_date(upstream.get("travelDateExact"))
    travel_date = upstream_date or upstream_exact or text(get_param(args, "travelDate"))
    trip_days = choose("tripDays", lambda value: count(value, r"(?:天|日)"))
    group_size = choose("groupSize", lambda value: count(value, r"(?:名师生|位师生|名|人|位)"))
    travel_included = choose("travelTimeIncluded", included)

    preferences = list_text(upstream.get("preference")) or list_text(get_param(args, "preference"))
    hard_constraints = list_text(upstream.get("hardConstraints"))
    transport_mode = text(upstream.get("transportMode"))
    additional_preferences = [*preferences, *hard_constraints]
    if transport_mode:
        additional_preferences.append("出行方式要求：" + transport_mode)

    conditions = {
        "departCity": choose("departCity"),
        "travelDate": travel_date,
        "tripDays": str(trip_days) if trip_days is not None else "",
        "travelTimeIncluded": "包含" if travel_included is True else "不包含" if travel_included is False else "",
        "groupSize": str(group_size) if group_size is not None else "",
        "budget": choose("budget"),
        "returnBy": choose("returnBy"),
        "preference": "；".join(dict.fromkeys(additional_preferences)),
    }
    extras = {}
    day = upstream_exact or exact_date(travel_date)
    if day:
        extras["travelDateExact"] = day
    if travel_included is not None:
        extras["travelTimeIncluded"] = travel_included
    for name in ("studentStage", "companions", "tripType", "transportMode"):
        value = text(upstream.get(name))
        if value:
            extras[name] = value
    if hard_constraints:
        extras["hardConstraints"] = hard_constraints
    if text(upstream.get("budget")):
        limit = upstream.get("budgetLimit")
        basis = text(upstream.get("budgetBasis"))
        if type(limit) in (int, float) and 0 <= limit < float("inf"):
            extras["budgetLimit"] = limit
        if basis in {"per_person", "group_total"}:
            extras["budgetBasis"] = basis

    questions = []
    if not conditions["departCity"]:
        questions.append("你们从哪个城市出发？")
    if not conditions["tripDays"]:
        questions.append("这次计划去几天？")
    context = {
        "schemaVersion": "destination-intake-v1",
        "modelConditions": conditions,
        "handoffExtras": extras,
    }
    return {
        **{name: conditions[name] for name in FIELDS},
        "requirementsContextJson": json.dumps(context, ensure_ascii=False),
        "bridgeStatus": "missing_conditions" if questions else "ready",
        "bridgeQuestion": "\n".join(questions),
    }
