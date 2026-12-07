import json


FIELDS = (
    "departCity", "travelDate", "tripDays", "travelTimeIncluded",
    "groupSize", "budget", "returnBy", "preference",
)
EXTRAS = {
    "travelDateExact", "travelTimeIncluded", "studentStage", "companions",
    "tripType", "transportMode", "hardConstraints", "budgetLimit", "budgetBasis",
}


def get_param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


def parse_object(raw, wrapper):
    for _ in range(4):
        if isinstance(raw, str):
            try:
                raw = json.loads(raw)
            except (TypeError, ValueError):
                return {}
        elif isinstance(raw, dict):
            if wrapper not in raw:
                return raw
            raw = raw[wrapper]
        else:
            return {}
    return {}


def model_text(value):
    if type(value) is bool:
        return "包含" if value else "不包含"
    if type(value) is int:
        return str(value)
    return " ".join(value.split()) if isinstance(value, str) else ""


def failure(status, note):
    return {"handoffStatus": status, "handoffSelectionJson": "", "handoffNote": note}


async def main(args: Args) -> Output:
    selection = parse_object(get_param(args, "selectionJson"), "selectionJson")
    if (
        selection.get("status") != "selected"
        or not model_text(selection.get("selectedDestination"))
        or not model_text(selection.get("studyDirection"))
        or selection.get("selectionSource") not in {"candidate", "manual"}
    ):
        return failure("not_selected", "这轮还没有确认目的地，不能交给景点筛选。")
    conditions = selection.get("conditions")
    if not isinstance(conditions, dict) or not all(model_text(conditions.get(k)) for k in ("departCity", "tripDays")):
        return failure("invalid_selection", "选城结果缺少有效出行条件，请重新比选。")

    raw_context = get_param(args, "requirementsContextJson")
    context = parse_object(raw_context, "requirementsContextJson")
    if raw_context not in (None, ""):
        snapshot = context.get("modelConditions")
        extras = context.get("handoffExtras")
        if (
            context.get("schemaVersion") != "destination-intake-v1"
            or not isinstance(snapshot, dict)
            or not isinstance(extras, dict)
            or any(model_text(snapshot.get(key)) != model_text(conditions.get(key)) for key in FIELDS)
        ):
            return failure("context_mismatch", "已确认城市，但出行条件和本轮选城记录不一致。请重新发起目的地比选。")
        conditions = {**conditions, **{key: value for key, value in extras.items() if key in EXTRAS}}

    handoff = {**selection, "conditions": conditions}
    return {
        "handoffStatus": "ready",
        "handoffSelectionJson": json.dumps(handoff, ensure_ascii=False),
        "handoffNote": "",
    }
