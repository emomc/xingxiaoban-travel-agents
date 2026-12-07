"""Share one authoritative trip sheet and invoke one actual specialist per step."""

import json
import re

from 行程状态 import StateError, apply_confirmation, load_state, record_artifact
from 角色分派 import plan
from 角色执行 import execute
from 续办景点 import MANUAL_REQUEST, resume_manual


PLATFORM_HAS_CONTINUATION = True
PLATFORM_CAN_CONFIRM_SPOTS = True


ARTIFACT_OUTPUTS = {
    "03": ("spots", "spotSelectionJson"),
    "04": ("transport", "transportPlanJson"),
    "05": ("route", "itineraryJson"),
    "06": ("budget", "budgetReviewJson"),
    "07": ("review", "feasibilityJson"),
    "08": ("presentation", "exportDataJson"),
}


def _dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _object(value):
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and value.strip():
        try:
            result = json.loads(value)
        except (ValueError, RecursionError):
            try:
                result = json.loads(value.translate(str.maketrans({'“': '"', '”': '"'})))
            except (ValueError, RecursionError):
                return {}
        return result if isinstance(result, dict) else {}
    return {}


def trip_summary(state):
    selection = state["selection"]
    c = selection["conditions"]
    pair = " → ".join(s for s in (c.get("departCity"), selection.get("selectedDestination")) if s)
    days = c.get("tripDays")
    included = c.get("travelTimeIncluded")
    duration = f"{days}天" if days else ""
    if days and included is not None:
        duration += "（含往返）" if included else "（往返另计）"
    head = [pair, c.get("travelDateExact") or c.get("travelDate"), duration,
            f"{c['groupSize']}人" if c.get("groupSize") else ""]
    details = [c.get("budget"), c.get("returnBy"), selection.get("studyDirection")]
    return "\n".join(" · ".join(x for x in row if x) for row in (head, details) if any(row))


async def run(raw_state=None, *, requested=None, evidence=None, confirmation=None,
              trip_id=None, allow_test_evidence=False):
    state = load_state(raw_state, trip_id=trip_id)
    if confirmation is not None:
        if not isinstance(confirmation, dict) or confirmation.get("confirmed") is not True:
            return {"status": "needs_confirmation", "state": state, "dispatch": {}, "result": {},
                    "replyText": "请先确认要修改哪些出行条件。"}
        state = apply_confirmation(state, confirmation.get("changes"),
                                   expected_revision=confirmation.get("revision"))

    dispatch = plan(state, requested, evidence=evidence)
    role = dispatch["role"]
    status = dispatch["status"]
    result = {}
    reply = dispatch["message"]
    if status == "ready":
        result = await execute(role, dispatch["inputs"], allow_test_evidence=allow_test_evidence)
        if role in ARTIFACT_OUTPUTS:
            stage, key = ARTIFACT_OUTPUTS[role]
            artifact = result.get(key)
            if artifact:
                state = record_artifact(state, stage, artifact, expected_revision=state["revision"])
        if role == "02" and dispatch.get("step") == "choose" and result.get("selectedDestination"):
            selected = _object(result.get("selectionJson"))
            state = apply_confirmation(state, {"selectedDestination": result["selectedDestination"],
                                               "studyDirection": selected.get("studyDirection")},
                                       expected_revision=state["revision"])
        answer_keys = ("itineraryText", "selectionText", "checkText", "comparisonText", "transportText",
                       "planText", "routeText", "budgetText", "reviewText", "feasibilityText", "routineText",
                       "targetsText", "catalogText", "replyText", "questionText", "handoffNote")
        reply = next((result[k] for k in answer_keys if isinstance(result.get(k), str) and result[k].strip()), reply)
        if role == "03" and dispatch["step"] == "intake" and result.get("requirementStatus") == "ready":
            reply = ("没有核实的场馆名单时，可先填写你已了解的博物馆、文化馆或研学基地。"
                     "手填只记录想去的地点，开放和团体预约仍待核实。\n\n" + MANUAL_REQUEST)
        if role == "02" and dispatch["step"] == "intake" and not reply:
            direction = state["selection"].get("studyDirection")
            reply = (f"已保留研学方向：{direction}。接下来比较候选城市；已有决定也可以直接填写城市。"
                     if direction else "这次研学想重点探究什么？有方向后可以比较候选城市，也可以直接填写你已经选定的城市。")
    if not reply:
        reply = "请补齐这一步所需的行程信息。" if status == "needs_input" else "已更新这一步的行程结果。"
    return {"status": status, "state": state, "dispatch": dispatch, "result": result, "replyText": reply}


def _param(args, name):
    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)
    return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


def _labeled_sheet(raw):
    """Accept the ordinary two-column table (or key:value lines) a teacher already has."""
    if not isinstance(raw, str) or len(raw) > 30000:
        return None
    names = {"出发地": "departCity", "出发城市": "departCity", "目的地": "selectedDestination",
             "目的地城市": "selectedDestination", "研学方向": "studyDirection", "研学主题": "studyDirection",
             "日期": "travelDate", "出行日期": "travelDate", "出行时间": "travelDate", "天数": "tripDays",
             "出行天数": "tripDays", "人数": "groupSize", "师生人数": "groupSize", "预算": "budget",
             "返校截止": "returnBy", "返校要求": "returnBy", "最晚返校": "returnBy",
             "往返是否计入": "travelTimeIncluded", "是否包含往返": "travelTimeIncluded",
             "学生学段": "studentStage", "其他偏好": "preference",
             "学校": "schoolNameOrAddress", "校名或地址": "schoolNameOrAddress", "校门地址": "schoolNameOrAddress"}
    # Chat may collapse pasted line breaks into spaces when forwarding its trigger.
    labels = "|".join(map(re.escape, sorted(names, key=len, reverse=True)))
    raw = re.sub(r"(?i)</?(?:p|div)>|<br\s*/?>", "\n", raw)
    raw = re.sub(rf"[ \t\u00a0\u3000;；]+(?=(?:\*\*)?(?:{labels})(?:\*\*)?\s*[：:])", "\n", raw)
    values = {}
    for line in raw.splitlines():
        parts = [x.strip() for x in re.split(r"[|｜\t：:]", line.strip().strip("|｜"), maxsplit=1)]
        if len(parts) == 2:
            name, value = parts
            key = names.get(name.strip("* "))
            if key and value and key not in values:
                values[key] = value.strip("* |｜")
    if len(values) < 2:
        return None
    city = values.pop("selectedDestination", None)
    direction = values.pop("studyDirection", None)
    days = values.get("tripDays", "")
    count = re.match(r"^\s*(\d+|[一二两三四五六七八九十]{1,3})(?:\s*[天日]|\s*$)", days)
    if count:
        values["tripDays"] = int(count[1]) if count[1].isdecimal() else count[1]
    size = re.fullmatch(r"(?:共\s*)?(\d+)\s*(?:名|位|人)?(?:师生|学生)?", values.get("groupSize", ""))
    if size:
        values["groupSize"] = int(size[1])
    included = values.get("travelTimeIncluded", "") or days
    if re.search(r"不(?:包含|包括|计入|含)|另计", included) or included == "否":
        values["travelTimeIncluded"] = False
    elif re.search(r"(?:包含|包括|计入|含).*往返|往返.*(?:计入|包含)", included) or included in {"是", "包含", "含", "计入"}:
        values["travelTimeIncluded"] = True
    elif included == days:
        values.pop("travelTimeIncluded", None)
    budget = values.get("budget", "")
    limit = re.search(r"(?:不超过|上限[为是]?|最多|≤)\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*元?", budget)
    if limit:
        values["budgetLimit"] = float(limit[1])
    if "人均" in budget or "每人" in budget:
        values["budgetBasis"] = "per_person"
    elif "总额" in budget or "总预算" in budget:
        values["budgetBasis"] = "group_total"
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", values.get("travelDate", "")):
        values["travelDateExact"] = values["travelDate"]
    if city in {"待定", "未定", "未确认", "还没定", "还没选", "待确认"}:
        city = None
    return {"status": "selected" if city else "pending", "selectedDestination": city,
            "selectionSource": "manual" if city else None, "studyDirection": direction, "conditions": values}


def _start_sheet(args):
    trusted_state = _param(args, "tripStateJson")
    if trusted_state:
        return trusted_state
    def import_sheet(value):
        return load_state(load_state(value)["selection"]) if value else None
    incoming = _param(args, "selectionJson")
    if incoming:
        return import_sheet(incoming)
    files = _param(args, "fileContents")
    if isinstance(files, list) and len(files) == 1 and (uploaded := (_object(files[0]) or _labeled_sheet(files[0]))):
        return import_sheet(uploaded)
    trigger = _param(args, "triggerText")
    if isinstance(trigger, str):
        raw = trigger.strip()
        if raw.startswith("打开研学行程单"):
            raw = raw[len("打开研学行程单"):].lstrip("：: \n")
        if typed := (_object(raw) or _labeled_sheet(raw)):
            return import_sheet(typed)
    return None


def _platform_response(status, state, reply, *, role="", inputs=None, result=None, token=""):
    return {"status": status, "nextRole": role or "", "tripStateJson": _dumps(state) if state else "",
            "roleInputJson": _dumps(inputs or {}), "roleResultJson": _dumps(result or {}),
            "replyText": reply, "spotPreviewToken": token}


async def _run_after_spots(state, evidence, spot_reply):
    statuses = {}
    latest = {}
    traffic_summary = ""
    for _ in range(5):
        dispatch = plan(state, evidence=evidence)
        role = dispatch["role"]
        if dispatch["status"] == "complete":
            break
        if dispatch["status"] != "ready" or role not in {"04", "05", "06", "07", "08"} or role in statuses:
            reply = dispatch.get("message") or "行程仍有需要补齐的条件。"
            if role == "05" and traffic_summary:
                reply = traffic_summary + "\n\n" + reply
            return _platform_response(dispatch["status"] if dispatch["status"] != "ready" else "needs_input",
                                      state, spot_reply + "\n\n" + reply, role=role,
                                      result={"completedRoles": statuses})
        try:
            item = await run(state, requested=role, evidence=evidence)
        except (StateError, ValueError, TypeError) as exc:
            return _platform_response(getattr(exc, "code", "invalid_input"), state,
                                      spot_reply + "\n\n" + str(exc), role=role,
                                      result={"completedRoles": statuses})
        latest = item["result"]
        if item["state"]["revision"] == state["revision"]:
            return _platform_response("needs_input", state, spot_reply + "\n\n" + item["replyText"],
                                      role=role, result={"completedRoles": statuses})
        state = item["state"]
        statuses[role] = latest.get("status", item["status"])
        if role == "04":
            traffic_summary = item["replyText"]
        if role == "08":
            return _platform_response("complete", state, "已确认每日景点。\n\n" + item["replyText"],
                                      result={"completedRoles": statuses, **latest})
    return _platform_response("complete", state, spot_reply, result={"completedRoles": statuses})


async def platform_main(args):
    try:
        raw = _start_sheet(args)
        evidence = _object(_param(args, "evidenceJson"))
        confirmation = _object(_param(args, "confirmationJson")) or None
        manual = _param(args, "manualSpotsText")
        spot_confirmation = _param(args, "spotConfirmationText")
        if manual or spot_confirmation:
            state = load_state(raw)
            if not PLATFORM_HAS_CONTINUATION:
                return _platform_response("needs_input", state, "请在景点续办节点继续。", role="03")
            if confirmation is not None:
                if confirmation.get("confirmed") is not True:
                    return _platform_response("needs_confirmation", state, "请先确认出行条件的修改。", role="03")
                state = apply_confirmation(state, confirmation.get("changes"), expected_revision=confirmation.get("revision"))
            outcome = await resume_manual(state, manual,
                                          confirmation_text=spot_confirmation if PLATFORM_CAN_CONFIRM_SPOTS else None,
                                          preview_token=_param(args, "previewToken"))
            if outcome["status"] != "confirmed":
                return _platform_response(outcome["status"], state, outcome["replyText"],
                                          role="03", token=outcome["previewToken"])
            state = record_artifact(state, "spots", outcome["spotSelectionJson"], expected_revision=state["revision"])
            return await _run_after_spots(state, evidence, outcome["replyText"])

        info = await run(raw, requested=_param(args, "requestedRole"), evidence=evidence, confirmation=confirmation)
        state, dispatch = info["state"], info["dispatch"]
        summary = trip_summary(state)
        reply = info["replyText"]
        if not raw:
            reply = "请上传已有的研学行程单，或告诉我这次的出发地、天数、往返是否计入和人数。"
        if summary and dispatch.get("role") == "03" and dispatch.get("step") == "intake":
            reply = f"已读取这次研学的行程单：\n{summary}\n\n{reply}"
        return _platform_response(info["status"], state, reply, role=dispatch.get("role"),
                                  inputs=dispatch.get("inputs"), result=info["result"])
    except (StateError, ValueError, TypeError) as exc:
        return _platform_response(getattr(exc, "code", "invalid_input"), None, str(exc))
