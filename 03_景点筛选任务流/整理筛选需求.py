import json
import re
import unicodedata
from datetime import date


EMPTY = {"", "null", "none", "undefined", "未提供", "未提及"}
UNDECIDED = {"待定", "未定", "不确定", "还没定", "没想好", "尚未确定", "还没选", "尚未选定", "目的地未定"}
NUMBERS = {char: i for i, char in enumerate("零一二三四五六七八九")}
NUMBERS["两"] = 2


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and "params" in params:
        params = params["params"]

    def read(key):
        return params.get(key) if isinstance(params, dict) else getattr(params, key, None)

    value = read(name)
    return read("@" + name) if value is None or value == "" else value


def parse_selection(value):
    for _ in range(4):
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except (TypeError, ValueError):
                return {}
        elif isinstance(value, dict):
            if "selectionJson" in value and "selectedDestination" not in value:
                value = value["selectionJson"]
            else:
                return value
        else:
            return {}
    return value if isinstance(value, dict) else {}


def clean_text(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    return None if value.casefold() in EMPTY else value


def decided_text(value):
    value = clean_text(value)
    return None if value and value.rstrip("。！!，,？?") in UNDECIDED else value


def positive_count(value):
    if type(value) is int:
        return value if value > 0 else None
    text = unicodedata.normalize("NFKC", clean_text(value) or "")
    text = re.sub(r"\s+", "", text)
    match = re.fullmatch(r"([0-9]{1,6}|[一二两三四五六七八九十]{1,3})(?:天|人|名|名师生)?", text)
    if not match:
        return None
    number = match.group(1)
    if number.isdigit():
        parsed = int(number)
    elif number in NUMBERS:
        parsed = NUMBERS[number]
    elif re.fullmatch(r"[一二两三四五六七八九]?十[一二三四五六七八九]?", number):
        tens, _, ones = number.partition("十")
        parsed = 10 * NUMBERS.get(tens, 1) + NUMBERS.get(ones, 0)
    else:
        return None
    return parsed if parsed > 0 else None


def included_value(value):
    if type(value) is bool:
        return value
    text = re.sub(r"\s+", "", clean_text(value) or "").casefold().rstrip("。！!，,")
    if text in {"false", "不包含", "不含", "不计入", "不包括", "不含往返", "不包含往返", "不包含往返交通", "往返另计"}:
        return False
    if text in {"true", "包含", "含", "计入", "包括", "含往返", "包含往返", "包含往返交通", "往返计入"}:
        return True
    return None


def exact_date(value):
    text = unicodedata.normalize("NFKC", clean_text(value) or "")
    match = re.fullmatch(r"([0-9]{4})\s*(?:年|[-/.])\s*([0-9]{1,2})\s*(?:月|[-/.])\s*([0-9]{1,2})\s*(?:日|号)?", text)
    if not match:
        return None
    try:
        return date(*(int(part) for part in match.groups())).isoformat()
    except ValueError:
        return None


def preference_text(value):
    if isinstance(value, list):
        parts = [clean_text(item) for item in value]
        return "；".join(part for part in parts if part) or None
    return clean_text(value)


async def main(args: Args) -> Output:
    previous = parse_selection(get_param(args, "selectionJson"))
    old = previous.get("conditions")
    old = old if isinstance(old, dict) else {}
    previous_missing = previous.get("missingFields")
    fillable = set(item for item in previous_missing if isinstance(item, str)) if isinstance(previous_missing, list) else set()
    raw = get_param(args, "supplementRaw")
    if isinstance(raw, str):
        wrapped = re.fullmatch(r"\x60{3}(?:json)?\s*(.*?)\s*\x60{3}", raw.strip(), flags=re.I | re.S)
        if wrapped:
            raw = wrapped[1]
    supplement = parse_selection(raw)

    def current_value(name):
        explicit = get_param(args, name)
        if explicit is not None and explicit != "":
            return explicit
        if name in {"selectedDestination", "tripDays", "studyDirection"} and name in fillable:
            return supplement.get(name)
        return None

    def merge(name, normalize=clean_text):
        current = normalize(current_value(name))
        return current if current is not None else normalize(old.get(name))

    old_city = decided_text(previous.get("selectedDestination")) if previous.get("status") in (None, "", "selected") else None
    city = decided_text(current_value("selectedDestination")) or old_city
    direction = decided_text(current_value("studyDirection")) or decided_text(previous.get("studyDirection"))

    current_date = clean_text(get_param(args, "travelDate"))
    old_date = clean_text(old.get("travelDate"))
    travel_date = current_date or old_date
    date_exact = exact_date(travel_date)
    if date_exact is None and (current_date is None or current_date == old_date):
        date_exact = exact_date(old.get("travelDateExact"))

    budget = merge("budget")
    old_budget = clean_text(old.get("budget"))
    same_budget = budget is not None and budget == old_budget
    inherited_limit = old.get("budgetLimit") if same_budget else None
    budget_limit = inherited_limit if type(inherited_limit) in (int, float) and 0 <= inherited_limit < float("inf") else None
    inherited_basis = clean_text(old.get("budgetBasis")) if same_budget else None
    raw_constraints = old.get("hardConstraints")
    hard_constraints = []
    if isinstance(raw_constraints, list):
        hard_constraints = list(dict.fromkeys(item for raw in raw_constraints if (item := clean_text(raw))))
        if budget != old_budget and old_budget in hard_constraints:
            hard_constraints.remove(old_budget)

    conditions = {
        "departCity": merge("departCity"),
        "tripDays": merge("tripDays", positive_count),
        "travelDate": travel_date,
        "travelDateExact": date_exact,
        "travelTimeIncluded": merge("travelTimeIncluded", included_value),
        "groupSize": merge("groupSize", positive_count),
        "studentStage": merge("studentStage"),
        "budget": budget,
        "budgetLimit": budget_limit,
        "budgetBasis": inherited_basis if inherited_basis in {"per_person", "group_total"} else None,
        "returnBy": merge("returnBy"),
        "preference": merge("preference", preference_text),
        "hardConstraints": hard_constraints,
    }

    checks = [
        ("selectedDestination", city, "这次研学去哪个城市？"),
        ("tripDays", conditions["tripDays"], "这次计划安排几天？"),
        ("studyDirection", direction, "这次研学想重点学习或体验什么？"),
    ]
    missing = [key for key, value, _ in checks if value is None]
    status = "need_input" if missing else "ready"
    demand = {
        "schemaVersion": "spot-demand-v1",
        "selectedDestination": city,
        "studyDirection": direction,
        "conditions": conditions,
        "missingFields": missing,
    }

    return {
        "demandJson": json.dumps(demand, ensure_ascii=False),
        "requirementStatus": status,
        "questionText": " ".join(question for _, value, question in checks if value is None),
    }
