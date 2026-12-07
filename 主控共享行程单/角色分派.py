"""Select the next travel role and project only its workflow inputs."""

import json
import math
from datetime import date


ROLES = ("01", "02", "03", "04", "05", "06", "07", "08")
ROLE_LABELS = {
    "01": "需求分析师", "02": "目的地比选师", "03": "景点筛选师",
    "04": "交通方式比选师", "05": "路线规划师", "06": "预算核算师",
    "07": "可行性复核师", "08": "行程呈现师",
}
DEFAULT_STEPS = {"01": "analyze", "02": "intake", "03": "intake", "04": "compare",
                 "05": "plan", "06": "budget", "07": "review", "08": "present"}
QUESTIONS = {
    "departCity": "你们从哪个城市出发？",
    "travelDate": "打算什么时候出发？",
    "tripDays": "计划安排几天？",
    "travelTimeIncluded": "这几天包含往返交通吗？",
    "studyDirection": "这次研学想重点学习或体验什么？",
    "transportOptionId": "请选择本次采用的交通方案编号，或先生成待核实行程草案。",
}
CONDITIONS = (
    "departCity", "travelDate", "travelDateExact", "tripDays",
    "travelTimeIncluded", "groupSize", "studentStage", "companions",
    "budget", "budgetLimit", "budgetBasis", "returnBy", "tripType",
    "preference", "hardConstraints", "transportMode", "schoolNameOrAddress",
)
CITY_MODEL_FIELDS = (
    "departCity", "travelDate", "tripDays", "travelTimeIncluded",
    "groupSize", "budget", "returnBy", "preference",
)
ARTIFACTS = {
    "03": ("spots", "spot-selection-v2", "selectedDestination"),
    "04": ("transport", "transport-plan-v1", "destination"),
    "05": ("route", "itinerary-v1", "selectedDestination"),
    "06": ("budget", "budget-review-v1", "selectedDestination"),
    "07": ("review", "feasibility-v1", "selectedDestination"),
    "08": ("presentation", "itinerary-export-v1", None),
}
# Optional substeps take values produced by earlier workflow nodes. Ordinary
# orchestration enters each role once using the default intake/execute step.
SUBSTEPS = {
    "02": {
        "directions": (("rawDirections",), ()),
        "compare": ((), (*CITY_MODEL_FIELDS, "studyDirection", "USER_INTERRUPTER_INPUT",
                          "themeCandidates", "logisticsCandidates", "finalContent", "finalContent_1")),
        "choose": (("comparisonJson",), ("USER_INTERRUPTER_INPUT", "userChoice")),
        "handoff": (("selectionJson",), ("requirementsContextJson",)),
    },
    "03": {
        "routine": (("demandJson",), ("routineRaw", "routinePatchRaw", "finalContent", "output")),
        "slots": (("demandJson", "routineJson"), ()),
        "targets": (("daySlotsJson",), ("targetsRaw", "previousTargetsJson", "finalContent", "output")),
        "search": (("demandJson", "slotTargetsJson"), ()),
        "evidence": ((), ("searchRaw", "pageRaw", "kbRaw")),
        "catalog": (("demandJson", "slotTargetsJson", "catalogRaw"), ("evidenceJson",)),
        "review": (("slotTargetsJson", "daySlotsJson"), ("catalogJson", "choiceMode", "selectedRaw", "manualRaw")),
        "revise": (("slotTargetsJson", "daySlotsJson", "previousReviewJson", "revisionRaw"), ("catalogJson",)),
        "confirm": (("reviewJson", "decision", "demandJson", "confirmedRoutineJson"), ()),
    },
}


def object_value(value, wrapper=None):
    for _ in range(4):
        if isinstance(value, dict):
            if wrapper and wrapper in value:
                value = value[wrapper]
                continue
            return value
        if not isinstance(value, str) or not value.strip():
            break
        try:
            value = json.loads(value)
        except (TypeError, ValueError, RecursionError):
            break
    return {}


def clean(value):
    return value.strip() if isinstance(value, str) else ""


def present(value):
    return value is not None and (not isinstance(value, str) or bool(value.strip()))


def number(value):
    return type(value) in (int, float) and 0 <= value < math.inf


def valid_date(value):
    value = clean(value)
    try:
        return bool(value and date.fromisoformat(value).isoformat() == value)
    except ValueError:
        return False


def same_city(a, b):
    a, b = clean(a), clean(b)
    return bool(a and b and a.removesuffix("市") == b.removesuffix("市"))


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def serialized(value):
    if isinstance(value, (dict, list)):
        return encode(value)
    return value


def stage_result(role, requested, *, status="ready", inputs=None, missing=(), message="", step="", mode="normal"):
    missing = list(missing)
    return {
        "role": role,
        "roleName": ROLE_LABELS.get(role),
        "requestedRole": requested,
        "status": status,
        "step": step or DEFAULT_STEPS.get(role, ""),
        "mode": mode,
        "inputs": inputs or {},
        "missing": missing,
        "message": message or "\n".join(QUESTIONS[k] for k in missing[:2] if k in QUESTIONS),
    }


def _base_conditions(selection):
    source = object_value(selection.get("conditions"))
    conditions = {k: source[k] for k in CONDITIONS if k in source}
    for name in ("tripDays", "groupSize"):
        val = conditions.get(name)
        if isinstance(val, str) and val.strip().isdigit() and len(val.strip()) <= 6:
            conditions[name] = int(val)
        elif val is not None and type(val) is not int:
            conditions.pop(name, None)
    if conditions.get("travelTimeIncluded") in ("包含", "true", "含往返"):
        conditions["travelTimeIncluded"] = True
    elif conditions.get("travelTimeIncluded") in ("不包含", "false", "往返另计"):
        conditions["travelTimeIncluded"] = False
    if conditions.get("budgetLimit") is not None and not number(conditions["budgetLimit"]):
        conditions.pop("budgetLimit", None)
    return conditions


def _missing_requirements(conditions):
    missing = []
    if not clean(conditions.get("departCity")):
        missing.append("departCity")
    if not (clean(conditions.get("travelDate")) or valid_date(conditions.get("travelDateExact"))):
        missing.append("travelDate")
    days = conditions.get("tripDays")
    if type(days) is not int or days <= 0:
        missing.append("tripDays")
    elif type(conditions.get("travelTimeIncluded")) is not bool:
        missing.append("travelTimeIncluded")
    return missing


def _artifact(artifacts, role, city):
    name, schema, city_field = ARTIFACTS[role]
    value = object_value(artifacts.get(name))
    if not value or value.get("schemaVersion") != schema or value.get("status") in {
        "missing_input", "invalid_input", "invalid_output",
    }:
        return {}
    if city_field and not same_city(value.get(city_field), city):
        return {}
    if role == "03" and (value.get("selectionConfirmed") is not True or not value.get("dayPlans") or not value.get("selectedSpots")):
        return {}
    if role == "05" and not value.get("days"):
        return {}
    return value


def _copy_evidence(inputs, evidence, objects=(), texts=()):
    for key in objects:
        value = object_value(evidence.get(key), key)
        if value:
            inputs[key] = encode(value)
    for key in texts:
        value = clean(evidence.get(key))
        if value:
            inputs[key] = value


def _substep(role, requested, evidence):
    step = clean(evidence.get("step"))
    if not step or step == "intake":
        return None
    spec = SUBSTEPS.get(role, {}).get(step)
    if not spec:
        return stage_result(role, requested, status="needs_input", missing=("step",), message="请选择该角色可执行的步骤。")
    required, optional = spec
    # Do not pass integration metadata or unrelated sources to child nodes.
    inputs = {"step": step}
    for key in (*required, *optional):
        value = evidence.get(key)
        if present(value):
            inputs[key] = serialized(value)
    missing = [key for key in required if key not in inputs]
    if step == "choose" and not any(clean(inputs.get(key)) for key in ("USER_INTERRUPTER_INPUT", "userChoice")):
        missing.append("userChoice")
    if step == "compare" and not any(key in inputs for key in ("themeCandidates", "logisticsCandidates", "finalContent", "finalContent_1")):
        missing.append("finalContent")
    return stage_result(role, requested, status="needs_input" if missing else "ready", step=step,
                        inputs=inputs, missing=missing,
                        message="当前步骤还缺少所需的交接结果。" if missing else "")


def plan(state, requested=None, *, evidence=None):
    """Return the next runnable role, exact node input names and any blocker.

    The caller must keep the user-facing approval separate from model
    proposals. Evidence is optional per execution and is never put into
    unrelated roles' inputs.
    """
    state, evidence = object_value(state), object_value(evidence)
    request = clean(requested) if requested is not None else None
    if request == "auto":
        request = None
    if request is not None and request not in ROLES:
        return stage_result(None, request, status="needs_input", missing=("requestedRole",),
                            message="请选择 01–08 中的角色。")
    if state.get("schemaVersion") != "trip-state-v1":
        return stage_result(None, request, status="needs_input", missing=("tripState",),
                            message="请先创建行程或载入已确认的行程单。")
    selection = object_value(state.get("selection"))
    conditions = _base_conditions(selection)
    city = clean(selection.get("selectedDestination")) if selection.get("status") == "selected" else ""
    direction = clean(selection.get("studyDirection"))
    artifacts = object_value(state.get("artifacts"))
    known = {role: _artifact(artifacts, role, city) for role in ARTIFACTS}
    missing = _missing_requirements(conditions)
    proposal = object_value(evidence.get("rawRequirements"), "requirementsJson")

    if request == "01" or missing:
        if proposal or request == "01":
            values = {**conditions, "destination": city or None, "studyDirection": direction or None}
            if city:
                values["destinationIntent"] = "confirmed"
            elif proposal.get("destinationIntent") == "undecided":
                values["destinationIntent"] = "undecided"
            # An extraction response may add details but blank cells are not edits.
            values.update({k: proposal[k] for k in (*CONDITIONS, "destination", "studyDirection", "destinationIntent")
                           if k in proposal and present(proposal[k])})
            inputs = {"rawRequirements": encode(values)}
            _copy_evidence(inputs, evidence, texts=("travelTimeReply",))
            return stage_result("01", request, inputs=inputs)
        return stage_result("01", request, status="needs_input", missing=missing)

    if not city or request == "02":
        if request == "02":
            sub = _substep("02", request, evidence)
            if sub:
                return sub
        requirements = {**conditions, "destination": city or None,
                        "destinationIntent": "confirmed" if city else "undecided",
                        "studyDirection": direction or None, "status": "ready"}
        return stage_result("02", request, inputs={"step": "intake", "requirementsJson": encode(requirements)})

    if request == "03" or not known["03"]:
        if request == "03":
            sub = _substep("03", request, evidence)
            if sub:
                return sub
        selected = {**selection, "selectedDestination": city, "conditions": conditions}
        inputs = {"step": "intake", "selectionJson": encode(selected)}
        if not direction:
            return stage_result("03", request, status="needs_input", inputs=inputs, missing=("studyDirection",))
        return stage_result("03", request, inputs=inputs)

    if request == "04" or not known["04"]:
        inputs = {"spotSelectionJson": encode(known["03"])}
        _copy_evidence(inputs, evidence, objects=("transportEvidenceJson",),
                       texts=("schoolNameOrAddress", "outboundDate", "inboundDate", "returnDeadline"))
        school = clean(conditions.get("schoolNameOrAddress"))
        if school:
            inputs["schoolNameOrAddress"] = school
        mode = "normal" if "transportEvidenceJson" in inputs else "draft"
        return stage_result("04", request, inputs=inputs, mode=mode)

    if request == "05" or not known["05"]:
        inputs = {"spotSelectionJson": encode(known["03"]), "transportPlanJson": encode(known["04"])}
        _copy_evidence(inputs, evidence, objects=("linkEvidenceJson",))
        raw_options = known["04"].get("options")
        eligible = {clean(row.get("optionId")) for row in raw_options if isinstance(row, dict)
                    and clean(row.get("optionId")) and row.get("usableForRouting") is True
                    and row.get("returnFeasibility") == "fits"} if isinstance(raw_options, list) else set()
        # Only apply_confirmation may write this field to the trusted state.
        # A raw model/router candidate ID is not a user selection.
        choice = clean(known["04"].get("selectedOptionId"))
        if choice and choice in eligible:
            inputs["transportOptionId"] = choice
            return stage_result("05", request, inputs=inputs)
        if choice or (eligible and evidence.get("allowDraft") is not True):
            return stage_result("05", request, status="needs_input", inputs=inputs,
                                missing=("transportOptionId",),
                                message=QUESTIONS["transportOptionId"])
        # Never let an old/unverified embedded choice bypass the gate.
        inputs["transportPlanJson"] = encode({**known["04"], "selectedOptionId": None})
        return stage_result("05", request, inputs=inputs, mode="draft",
                            message="交通时间待核实，只生成行程草案。")

    if request == "06" or not known["06"]:
        inputs = {"itineraryJson": encode(known["05"])}
        _copy_evidence(inputs, evidence, objects=("quoteJson",))
        return stage_result("06", request, inputs=inputs,
                            mode="normal" if "quoteJson" in inputs else "draft")

    inputs = {
        "spotSelectionJson": encode(known["03"]), "transportPlanJson": encode(known["04"]),
        "itineraryJson": encode(known["05"]), "budgetReviewJson": encode(known["06"]),
    }
    if request == "07" or not known["07"]:
        _copy_evidence(inputs, evidence, objects=("verificationEvidenceJson",))
        return stage_result("07", request, inputs=inputs,
                            mode="normal" if "verificationEvidenceJson" in inputs else "draft")
    if request == "08" or not known["08"]:
        inputs["feasibilityJson"] = encode(known["07"])
        return stage_result("08", request, inputs=inputs,
                            mode="normal" if known["07"].get("status") == "reviewed" else "draft")
    return stage_result(None, request, status="complete",
                        message="当前行程单已有呈现结果。修改条件后会重新计算受影响的部分。")
