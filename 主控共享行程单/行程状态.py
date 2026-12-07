"""共享行程单的纯数据操作。写入和版本比较由总控执行，不依赖聊天记录。"""

import copy
import hashlib
import json
import math
import re
import uuid
from datetime import date
from decimal import Decimal


STATE_SCHEMA = "trip-state-v1"
STAGES = ("spots", "transport", "route", "budget", "review", "presentation")
ARTIFACTS = {
    "spots": ("spotSelectionJson", "spot-selection-v2"),
    "transport": ("transportPlanJson", "transport-plan-v1"),
    "route": ("itineraryJson", "itinerary-v1"),
    "budget": ("budgetReviewJson", "budget-review-v1"),
    "review": ("feasibilityJson", "feasibility-v1"),
    "presentation": ("exportDataJson", "itinerary-export-v1"),
}
CONDITION_KEYS = (
    "departCity", "travelDate", "travelDateExact", "tripDays", "travelTimeIncluded",
    "companions", "groupSize", "studentStage", "budget", "budgetLimit", "budgetBasis",
    "preference", "tripType", "transportMode", "returnBy", "hardConstraints", "schoolNameOrAddress",
)
BUDGET_KEYS = {"budget", "budgetLimit", "budgetBasis"}
MISSING = {"", "none", "null", "undefined", "未提供", "未定", "还没定", "还未确定", "待定", "不确定", "没想好", "目的地未定", "目的地还没定"}
TRUE = {"true", "包含", "含", "包括", "含往返", "包含往返", "包含往返交通", "含往返交通", "往返计入", "是"}
FALSE = {"false", "不包含", "不含", "不包括", "不含往返", "不包含往返", "不包含往返交通", "不含往返交通", "往返另计", "否"}
SOURCES = {"candidate", "manual", "requirements", "confirmed_table"}
STATE_WRAPPERS = ("tripStateJson", "tripState", "handoffSelectionJson", "selectionJson", "requirementsJson")
STATE_LIMIT = 1_000_000


class StateError(ValueError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def _fail(code, message):
    raise StateError(code, message)


def _serialize(value):
    try:
        result = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError, RecursionError):
        _fail("invalid_json", "行程状态不是可传递的 JSON 数据。")
    if len(result) > STATE_LIMIT:
        _fail("state_too_large", "行程数据超出当前总控节点的容量。")
    return result


def _obj(raw, wrappers=(), optional=False):
    if optional and raw in (None, ""):
        return {}
    for _ in range(6):
        if isinstance(raw, str):
            if len(raw) > STATE_LIMIT:
                _fail("state_too_large", "输入超出当前总控节点的容量。")
            try:
                raw = json.loads(raw)
            except (ValueError, RecursionError):
                _fail("invalid_json", "未能读取行程 JSON，请检查表单或节点的传参。")
        elif isinstance(raw, dict):
            if "schemaVersion" not in raw:
                key = next((key for key in wrappers if key in raw and raw[key] not in (None, "")), None)
                if key:
                    raw = raw[key]
                    continue
            _serialize(raw)
            return raw
        else:
            break
    _fail("invalid_json", "行程数据必须是一个 JSON 对象。")


def _text(value, key):
    if value is None:
        return None
    if not isinstance(value, str):
        _fail("invalid_field", f"{key} 必须是文本。")
    value = value.strip()
    if value.casefold().rstrip("。！!，,？?") in MISSING:
        return None
    if len(value) > 1000:
        _fail("invalid_field", f"{key} 太长，请保留与本次行程有关的内容。")
    return value


def _strings(value, key):
    if value is None:
        return []
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list) or len(value) > 50:
        _fail("invalid_field", f"{key} 必须是最多 50 条的文本清单。")
    return list(dict.fromkeys(item for raw in value if (item := _text(raw, key))))


def _count(value, key, suffix):
    if value in (None, ""):
        return None
    if isinstance(value, str):
        match = re.fullmatch(r"([0-9]{1,7}|[一二两三四五六七八九十]{1,3})\s*(?:" + suffix + r")?", value.strip())
        value = match.group(1) if match else None
        digits = dict(zip("一二三四五六七八九", range(1, 10)), 两=2)
        if value and value.isascii():
            value = int(value)
        elif value in digits:
            value = digits[value]
        elif value and re.fullmatch(r"[一二三四五六七八九]?十[一二三四五六七八九]?", value):
            tens, _, units = value.partition("十")
            value = digits.get(tens, 1) * 10 + digits.get(units, 0)
    if type(value) is not int or not 1 <= value <= 9_999_999:
        _fail("invalid_field", f"{key} 必须是大于零的整数。")
    return value


def _boolean(value, key):
    if value is None or type(value) is bool:
        return value
    if isinstance(value, str):
        value = re.sub(r"\s+", "", value.casefold()).rstrip("。！？!?")
        if value in MISSING:
            return None
        if value in TRUE:
            return True
        if value in FALSE:
            return False
    _fail("invalid_field", f"{key} 必须明确填写包含或不包含。")


def _money(value):
    if value in (None, ""):
        return None
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,9}(?:\.[0-9]{1,2})?", value.strip()):
        value = float(value) if "." in value else int(value)
    if type(value) not in (int, float) or not 0 <= value <= 999_999_999.99 or not math.isfinite(value) or Decimal(str(value)).as_tuple().exponent < -2:
        _fail("invalid_field", "budgetLimit 必须是明确的非负金额。")
    return value


def _exact(value):
    if not value:
        return None
    match = re.fullmatch(r"([0-9]{4})[年/-]([0-9]{1,2})[月/-]([0-9]{1,2})[日号]?", value)
    if not match:
        return None
    try:
        return date(*(int(n) for n in match.groups())).isoformat()
    except ValueError:
        return None


def _budget_fields(raw, upper, basis):
    parsed_limit = None
    parsed_basis = None
    if raw:
        concise = re.sub(r"\s+", "", raw).rstrip("。！!，,；;")
        prefix = re.match(r"^(人均|每人|团体(?:总预算|总额|总计)?|总预算|全团|全组|合计)", concise)
        if prefix:
            parsed_basis = "per_person" if prefix.group(1) in {"人均", "每人"} else "group_total"
        bound = re.fullmatch(r"(?:(?:人均|每人|团体(?:总预算|总额|总计)?|总预算|全团(?:总预算|总额)?|全组|合计)(?:预算)?)?(?:预算)?(?:不超过|上限(?:为)?|最多|≤)([0-9]{1,9}(?:\.[0-9]{1,2})?)元?(?:人民币)?", concise)
        if bound:
            parsed_limit = _money(bound.group(1))
        if upper is not None and parsed_limit is not None and upper != parsed_limit:
            _fail("conflicting_budget", "预算原话与填写的上限不一致。")
        if basis and parsed_basis and basis != parsed_basis:
            _fail("conflicting_budget", "预算原话与填写的预算口径不一致。")
        return raw, upper if upper is not None else parsed_limit, basis or parsed_basis
    if upper is not None:
        prefix = {"per_person": "人均", "group_total": "团体总额"}.get(basis, "预算")
        return f"{prefix}不超过{upper}元", upper, basis
    return None, None, None


def _conditions(raw):
    if not isinstance(raw, dict):
        _fail("invalid_conditions", "行程单的出行条件不是有效对象。")
    out = {}
    for key in CONDITION_KEYS:
        value = raw.get(key)
        if key in ("tripDays", "groupSize"):
            out[key] = _count(value, key, "天" if key == "tripDays" else "人|名|名师生")
        elif key == "travelTimeIncluded":
            out[key] = _boolean(value, key)
        elif key == "budgetLimit":
            out[key] = _money(value)
        elif key == "hardConstraints":
            out[key] = _strings(value, key)
        elif key == "preference":
            out[key] = "；".join(_strings(value, key)) or None
        else:
            out[key] = _text(value, key)
    exact = _exact(out["travelDateExact"])
    from_text = _exact(out["travelDate"])
    if out["travelDateExact"] is not None and exact is None:
        _fail("invalid_field", "精确日期必须是有效的年月日。")
    if exact and from_text and exact != from_text:
        _fail("conflicting_date", "行程日期原话与填写的精确日期不一致。")
    out["travelDateExact"] = exact or from_text
    out["budgetBasis"] = {"人均": "per_person", "每人": "per_person", "团体总额": "group_total", "全团": "group_total"}.get(out["budgetBasis"], out["budgetBasis"])
    if out["budgetBasis"] not in {None, "per_person", "group_total"}:
        _fail("invalid_field", "预算口径只能是人均或团体总额。")
    out["budget"], out["budgetLimit"], out["budgetBasis"] = _budget_fields(out["budget"], out["budgetLimit"], out["budgetBasis"])
    return out


def _selection(raw):
    # A filled form may use the flat existing fields, but its city is authoritative only after confirmation.
    conditions = _conditions(raw.get("conditions", raw))
    status = raw.get("status")
    source = raw.get("selectionSource")
    city = None
    if status == "selected" or raw.get("confirmed") is True:
        city = _text(raw.get("selectedDestination", raw.get("destination")), "selectedDestination")
        if status == "selected" and not city:
            _fail("invalid_selection", "行程单标记为已选城市，但没有有效的城市名称。")
    elif raw.get("destinationIntent") == "confirmed":
        city = _text(raw.get("destination"), "selectedDestination")
        source = "requirements"
    if city and (not isinstance(source, str) or source not in SOURCES):
        source = "confirmed_table"
    return {
        "status": "selected" if city else "pending",
        "selectedDestination": city,
        "selectionSource": source if city else None,
        "studyDirection": _text(raw.get("studyDirection"), "studyDirection"),
        "conditions": conditions,
    }


def _trip_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        _fail("invalid_trip_id", "缺少有效的行程编号。")
    return value


def _city(value):
    return (value.strip() if isinstance(value, str) else "").removesuffix("市")


def _digest(value):
    return hashlib.sha256(_serialize(value).encode("utf-8")).hexdigest() if value else None


def _list(data, key, *, nonempty=False):
    values = data.get(key)
    if not isinstance(values, list) or (nonempty and not values) or any(not isinstance(value, dict) for value in values):
        _fail("invalid_artifact", f"角色没有交回有效的 {key} 清单。")
    return values


def _check_conditions(data, selection, fields):
    conditions = data.get("conditions")
    if not isinstance(conditions, dict):
        _fail("invalid_artifact", "角色没有交回本次行程条件。")
    actual = _conditions(conditions)
    expected = selection["conditions"]
    for key in fields:
        if actual.get(key) != expected.get(key):
            _fail("artifact_mismatch", f"角色结果中的 {key} 与当前行程单不一致。")


def _check_artifact(stage, payload, selection, artifacts):
    city = _city(selection["selectedDestination"])
    if not city:
        _fail("prerequisite_missing", "先确认城市，再记录后续角色的结果。")
    previous = STAGES[:STAGES.index(stage)]
    if any(key not in artifacts for key in previous):
        _fail("prerequisite_missing", "缺少前序角色的结果。")
    wrapper, schema = ARTIFACTS[stage]
    data = _obj(payload, (wrapper,))
    if data.get("schemaVersion") != schema:
        _fail("invalid_artifact", "角色输出的格式不符合约定。")
    status = data.get("status")
    if stage != "spots" and not isinstance(status, str):
        _fail("invalid_artifact", "角色没有交回有效的状态。")
    if stage == "presentation":
        word = data.get("wordText")
        if data.get("title") != f"{selection['selectedDestination']}师生研学清单" or not isinstance(word, str) or not word.strip():
            _fail("artifact_mismatch", "整理结果不是当前城市的行程清单。")
    elif _city(data.get("destination") if stage == "transport" else data.get("selectedDestination")) != city:
        _fail("artifact_mismatch", "角色结果属于另一个目的地。")
    if stage == "spots":
        if not selection["studyDirection"] or data.get("studyDirection") != selection["studyDirection"]:
            _fail("artifact_mismatch", "景点结果的研学方向与当前行程不一致。")
        routine = data.get("routine")
        if data.get("selectionConfirmed") is not True or not isinstance(routine, dict) or routine.get("confirmed") is not True or data.get("conflicts"):
            _fail("prerequisite_missing", "景点和团体作息须已确认，且不能有未解决的冲突。")
        _list(data, "selectedSpots", nonempty=True)
        _list(data, "dayPlans", nonempty=True)
        _check_conditions(data, selection, ("departCity", "travelDate", "travelDateExact", "tripDays", "travelTimeIncluded", "groupSize", "studentStage", "budget", "budgetLimit", "budgetBasis", "returnBy", "preference", "hardConstraints"))
    elif stage == "transport":
        _list(data, "options")
        if status not in {"has_verified_windows", "needs_verification"} or data.get("spotSelection") != artifacts["spots"]:
            _fail("artifact_mismatch", "交通结果未使用本次已确认的景点清单。")
        transport_conditions = data.get("conditions")
        spot_conditions = artifacts["spots"]["conditions"]
        if not isinstance(transport_conditions, dict) or {key: value for key, value in transport_conditions.items() if key != "returnDeadline" or key in spot_conditions} != spot_conditions or _city(data.get("origin")) != _city(selection["conditions"]["departCity"]):
            _fail("artifact_mismatch", "交通结果的出发地或出行条件不一致。")
        chosen = data.get("selectedOptionId")
        if chosen is not None and not any(option.get("optionId") == chosen and option.get("usableForRouting") is True for option in data["options"]):
            _fail("invalid_artifact", "已选交通方案不在可用候选中。")
    elif stage == "route":
        _list(data, "days", nonempty=True)
        if status not in {"conflict", "draft_needs_verification", "draft_ready_for_review"} or data.get("conditions") != artifacts["spots"].get("conditions"):
            _fail("artifact_mismatch", "路线草案未使用本次已确认的行程条件。")
        if data.get("selectedTransportOptionId") != artifacts["transport"].get("selectedOptionId"):
            _fail("artifact_mismatch", "路线草案使用了未经主控确认的交通方案。")
    elif stage == "budget":
        if status not in {"over_budget", "pending_quotes", "missing_budget_basis", "within_budget", "range_crosses_limit"}:
            _fail("invalid_artifact", "预算节点尚未返回有效核算结果。")
        conditions = selection["conditions"]
        if data.get("groupSize") != conditions["groupSize"]:
            _fail("artifact_mismatch", "预算核算人数与当前行程不一致。")
        if conditions["budgetLimit"] is not None and conditions["budgetBasis"] is not None:
            if _money(data.get("budgetLimit")) != conditions["budgetLimit"] or data.get("budgetBasis") != conditions["budgetBasis"]:
                _fail("artifact_mismatch", "预算核算的上限或口径与当前行程不一致。")
    elif stage == "review":
        reviewed_stages = {"routeDigest": "route", "budgetDigest": "budget", "transportDigest": "transport", "spotDigest": "spots"}
        if status not in {"conflict", "needs_verification", "reviewed"} or any(data.get(key) != _digest(artifacts[role]) for key, role in reviewed_stages.items()):
            _fail("artifact_mismatch", "复核结果没有使用同一版的景点、交通、路线和预算。")
    elif stage == "presentation" and status not in {"conflict", "needs_verification", "reviewed_draft"}:
        _fail("invalid_artifact", "行程呈现尚未生成有效草案。")
    return copy.deepcopy(data)


def load_state(raw=None, *, trip_id=None):
    """Load a prior state or turn an existing prefilled/confirmed sheet into a new trip."""
    raw = _obj(raw, STATE_WRAPPERS, optional=True)
    bound_id = _trip_id(trip_id) if trip_id is not None else None
    if raw.get("schemaVersion") == STATE_SCHEMA:
        actual_id = _trip_id(raw.get("tripId"))
        if bound_id is not None and actual_id != bound_id:
            _fail("wrong_trip", "这份数据不属于当前行程。")
        revision = raw.get("revision")
        if type(revision) is not int or revision < 1:
            _fail("invalid_revision", "行程单没有有效版本。")
        selection_raw, artifacts_raw = raw.get("selection"), raw.get("artifacts")
        if not isinstance(selection_raw, dict) or not isinstance(artifacts_raw, dict) or set(artifacts_raw) - set(STAGES):
            _fail("invalid_state", "行程单结构不完整。")
        selection = _selection(selection_raw)
        artifacts = {}
        for stage in STAGES:
            if stage in artifacts_raw:
                artifacts[stage] = _check_artifact(stage, artifacts_raw[stage], selection, artifacts)
        return {"schemaVersion": STATE_SCHEMA, "tripId": actual_id, "revision": revision, "selection": selection, "artifacts": artifacts}
    if "schemaVersion" in raw or raw and not set(raw) & ({"status", "confirmed", "conditions", "selectedDestination", "destination", "destinationIntent", "studyDirection"} | set(CONDITION_KEYS)):
        _fail("invalid_state", "输入不是已确认选城表或共享行程单。")
    return {"schemaVersion": STATE_SCHEMA, "tripId": bound_id or uuid.uuid4().hex, "revision": 1, "selection": _selection(raw), "artifacts": {}}


def _working(state, expected_revision):
    if not isinstance(state, dict) or state.get("schemaVersion") != STATE_SCHEMA:
        _fail("invalid_state", "请先建立共享行程单。")
    current = load_state(state)
    if type(expected_revision) is not int or expected_revision != current["revision"]:
        _fail("revision_conflict", "行程单已经更新，请读取最新版本再继续。")
    return current


def _invalidate(artifacts, first):
    for key in STAGES[STAGES.index(first):]:
        artifacts.pop(key, None)


def _changed_constraints(old, new, supplied):
    """Remove only mirrored constraints when their owning confirmed field changes."""
    obsolete = set()
    for key in ("budget", "returnBy"):
        if old[key] and old[key] != new[key]:
            obsolete.add(old[key])
    if old["travelTimeIncluded"] is not new["travelTimeIncluded"] or old["tripDays"] != new["tripDays"]:
        if old["tripDays"] is not None:
            days = {str(old["tripDays"])}
            numerals = {1: "一", 2: "两", 3: "三", 4: "四", 5: "五", 6: "六", 7: "七", 8: "八", 9: "九", 10: "十"}
            if old["tripDays"] in numerals:
                days.add(numerals[old["tripDays"]])
            if old["tripDays"] == 2:
                days.add("二")
            prefix = "包含" if old["travelTimeIncluded"] is True else "不包含" if old["travelTimeIncluded"] is False else None
            if prefix:
                obsolete.update(f"{n}天{p}{tail}" for n in days for p in (prefix, prefix.replace("包含", "含")) for tail in ("往返", "往返交通", "往返交通时间"))
    normalized = {value.rstrip("。；;") for value in obsolete}
    return [value for value in supplied if value.rstrip("。；;") not in normalized]


def _sync_budget(artifacts, conditions):
    for key in ("spots", "transport", "route"):
        if key in artifacts:
            target = artifacts[key].get("conditions", {})
            for field in BUDGET_KEYS | {"hardConstraints"}:
                target[field] = copy.deepcopy(conditions[field])
    if "transport" in artifacts and "spots" in artifacts:
        artifacts["transport"]["spotSelection"] = copy.deepcopy(artifacts["spots"])


def apply_confirmation(state, changes, *, expected_revision):
    """Apply already confirmed fields. Upstream must ask for confirmation before calling."""
    current = _working(state, expected_revision)
    if not isinstance(changes, dict) or set(changes) - {"selectedDestination", "studyDirection", "conditions", "transportOptionId"}:
        _fail("invalid_patch", "修改字段不在本次可确认的行程字段中。")
    patch = changes.get("conditions", {})
    if not isinstance(patch, dict) or set(patch) - set(CONDITION_KEYS):
        _fail("invalid_patch", "存在不能写入行程单的条件字段。")
    old = current["selection"]
    prior = old["conditions"]
    values = {**prior, **patch}
    if "travelDate" in patch and patch["travelDate"] != prior["travelDate"] and "travelDateExact" not in patch:
        values["travelDateExact"] = None
    if "budget" in patch and patch["budget"] != prior["budget"]:
        for key in ("budgetLimit", "budgetBasis"):
            if key not in patch:
                values[key] = None
    if "budget" not in patch and any(key in patch and patch[key] != prior[key] for key in ("budgetLimit", "budgetBasis")):
        values["budget"] = None
    conditions = _conditions(values)
    if "hardConstraints" not in patch:
        conditions["hardConstraints"] = _changed_constraints(prior, conditions, conditions["hardConstraints"])
    destination = _text(changes.get("selectedDestination", old["selectedDestination"]), "selectedDestination")
    direction = _text(changes.get("studyDirection", old["studyDirection"]), "studyDirection")
    source = old["selectionSource"] if destination == old["selectedDestination"] else "manual"
    new = {"status": "selected" if destination else "pending", "selectedDestination": destination,
           "selectionSource": source if destination else None, "studyDirection": direction, "conditions": conditions}
    artifacts = current["artifacts"]
    fields = {key for key in CONDITION_KEYS if prior[key] != conditions[key]}
    if destination != old["selectedDestination"] or direction != old["studyDirection"]:
        _invalidate(artifacts, "spots")
    elif fields:
        direct = fields - ({"hardConstraints"} if "hardConstraints" not in patch else set())
        if direct and direct <= BUDGET_KEYS:
            _invalidate(artifacts, "budget")
            _sync_budget(artifacts, conditions)
        elif direct and direct <= {"transportMode", "schoolNameOrAddress"}:
            _invalidate(artifacts, "transport")
        else:
            _invalidate(artifacts, "spots")
    transport_changed = False
    if "transportOptionId" in changes:
        transport = artifacts.get("transport")
        option_id = _text(changes["transportOptionId"], "transportOptionId")
        if not transport or (option_id is not None and not any(row.get("optionId") == option_id and row.get("usableForRouting") is True for row in transport["options"])):
            _fail("invalid_transport_selection", "当前版本没有这个可用于排程的交通候选。")
        if transport.get("selectedOptionId") != option_id:
            transport["selectedOptionId"] = option_id
            _invalidate(artifacts, "route")
            transport_changed = True
    if new != old or transport_changed:
        current["selection"] = new
        current["revision"] += 1
    return load_state(current)


def record_artifact(state, stage, payload, *, expected_revision):
    """Store output from a configured role, not from an untrusted user or prompt."""
    current = _working(state, expected_revision)
    if stage not in ARTIFACTS:
        _fail("unknown_stage", "该角色不能直接写入共享行程单。")
    artifacts = current["artifacts"]
    incoming = _check_artifact(stage, payload, current["selection"], artifacts)
    if stage == "transport" and incoming.get("selectedOptionId") is not None:
        _fail("invalid_transport_selection", "交通节点只提供候选，选中方案必须由用户确认。")
    if artifacts.get(stage) != incoming:
        _invalidate(artifacts, stage)
        artifacts[stage] = incoming
        current["revision"] += 1
    _serialize(current)
    return current
