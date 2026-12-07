"""执行伴小行实际 Python 节点；不访问外部平台、不补造证据或用户确认。"""

from collections.abc import Mapping
from functools import lru_cache
import json
from pathlib import Path
import re
from runpy import run_path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent.parent

CONDITION_INPUTS = (
    "departCity", "travelDate", "tripDays", "travelTimeIncluded", "groupSize", "budget",
    "returnBy", "preference",
)
SPOT_INTAKE_INPUTS = (
    "selectionJson", "supplementRaw", "selectedDestination", "studyDirection", "studentStage",
    *CONDITION_INPUTS,
)
SPOT_REVIEW_INPUTS = ("slotTargetsJson", "daySlotsJson", "catalogJson")
REVIEW_INPUTS = (
    "itineraryJson", "routePlanJson", "transportPlanJson", "spotSelectionJson", "budgetReviewJson",
    "budgetReportJson",
)

# A fixed registry avoids interpreting model-supplied filenames or action names.
STEPS = {
    "01": {"analyze": ("01_需求分析任务流/校验并分流需求.py", ("rawRequirements", "travelTimeReply"), None)},
    "02": {
        "intake": ("02_目的地比选任务流/承接出行需求.py", ("requirementsJson", *CONDITION_INPUTS), None),
        "directions": ("02_目的地比选任务流/整理方向选项.py", ("rawDirections",), None),
        "compare": ("02_目的地比选任务流/合并比选.py", (*CONDITION_INPUTS, "studyDirection",
                     "USER_INTERRUPTER_INPUT", "themeCandidates", "logisticsCandidates", "finalContent", "finalContent_1"), None),
        "choose": ("02_目的地比选任务流/确认城市.py", ("comparisonJson", "USER_INTERRUPTER_INPUT", "userChoice"), None),
        "handoff": ("02_目的地比选任务流/补全选城交接.py", ("selectionJson", "requirementsContextJson"), None),
    },
    "03": {
        "intake": ("03_景点筛选任务流/整理筛选需求.py", SPOT_INTAKE_INPUTS, None),
        "routine": ("03_景点筛选任务流/校验作息.py", ("demandJson", "routineRaw", "routinePatchRaw", "finalContent", "output"), None),
        "slots": ("03_景点筛选任务流/生成活动时段.py", ("demandJson", "routineJson"), None),
        "targets": ("03_景点筛选任务流/校验分时段目标.py", ("daySlotsJson", "targetsRaw", "previousTargetsJson", "finalContent", "output"), None),
        "search": ("03_景点筛选任务流/检索与候选.py", ("demandJson", "slotTargetsJson"), "query"),
        "evidence": ("03_景点筛选任务流/检索与候选.py", ("searchRaw", "pageRaw", "kbRaw"), "evidence"),
        "catalog": ("03_景点筛选任务流/检索与候选.py", ("demandJson", "slotTargetsJson", "evidenceJson", "catalogRaw"), "catalog"),
        "review": ("03_景点筛选任务流/选择与复检.py", (*SPOT_REVIEW_INPUTS, "choiceMode", "selectedRaw", "manualRaw"), "review"),
        "revise": ("03_景点筛选任务流/选择与复检.py", (*SPOT_REVIEW_INPUTS, "previousReviewJson", "revisionRaw"), "revise"),
        "confirm": ("03_景点筛选任务流/选择与复检.py", ("reviewJson", "decision", "demandJson", "confirmedRoutineJson"), "confirm"),
    },
    "04": {"compare": ("04_交通方式比选任务流/核算交通窗口.py", (
        "spotSelectionJson", "transportEvidenceJson", "schoolNameOrAddress", "outboundDate", "inboundDate",
        "returnDeadline",
    ), None)},
    "05": {"plan": ("05_路线规划任务流/整理逐日时间轴.py", (
        "spotSelectionJson", "attractionPlanJson", "transportPlanJson", "transportOptionId", "linkEvidenceJson",
    ), None)},
    "06": {"budget": ("06_预算核算任务流/核算师生团体预算.py", ("itineraryJson", "routePlanJson", "quoteJson"), None)},
    "07": {"review": ("07_可行性复核任务流/核验行程.py", (*REVIEW_INPUTS, "verificationEvidenceJson"), None)},
    "08": {"present": ("08_行程呈现任务流/呈现研学清单.py", (*REVIEW_INPUTS, "feasibilityJson"), None)},
}

DEFAULT_STEP = {
    "01": "analyze", "02": "handoff", "03": "intake", "04": "compare", "05": "plan",
    "06": "budget", "07": "review", "08": "present",
}

_LINK_RE = re.compile(r"https?://[^\s<>\"'\\，。；、]+", re.IGNORECASE)
_EXAMPLE_HOSTS = frozenset({"example.com", "example.org", "example.net", "localhost"})
_TEST_MARKERS = frozenset({"synthetic", "testfixture", "syntheticevidence", "issynthetic", "istestfixture", "demo"})


def _looks_like_test(value, depth=0):
    """Recognize known placeholders; authenticity still comes from the actual provider."""
    if depth >= 12:
        return False
    if isinstance(value, Mapping):
        return any(
            (isinstance(k, str) and re.sub(r"[^a-z]", "", k.casefold()) in _TEST_MARKERS and v is True)
            or _looks_like_test(v, depth + 1)
            for k, v in value.items()
        )
    if isinstance(value, (list, tuple)):
        return any(_looks_like_test(item, depth + 1) for item in value)
    if not isinstance(value, str):
        return False
    raw = value.lstrip()
    if raw.startswith(("{", "[", '"')):
        try:
            decoded = json.loads(raw)
        except (ValueError, RecursionError):
            pass
        else:
            return _looks_like_test(decoded, depth + 1)
    for link in _LINK_RE.findall(value):
        try:
            host = (urlsplit(link).hostname or "").rstrip(".").casefold()
        except ValueError:
            continue
        if host in _EXAMPLE_HOSTS or host.endswith((".example.com", ".example.org", ".example.net",
                                                   ".invalid", ".localhost", ".test", ".example")):
            return True
    return False


def _plan_object(value):
    for _ in range(4):
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except (ValueError, RecursionError):
                return {}
        elif isinstance(value, Mapping):
            if "options" in value or "transportPlanJson" not in value:
                return dict(value)
            value = value["transportPlanJson"]
        else:
            return {}
    return dict(value) if isinstance(value, Mapping) else {}


def _as_platform_value(value):
    if isinstance(value, Mapping):
        value = dict(value)
    if isinstance(value, (dict, list, tuple)):
        return json.dumps(value, ensure_ascii=False, allow_nan=False)
    return value


@lru_cache(maxsize=24)
def _load(path):
    return run_path(str(ROOT / path), init_globals={"Args": dict, "Output": dict})["main"]


async def execute(role, inputs, *, allow_test_evidence=False):
    """Call one real repository node and return its original result keys.

    For compound roles, set inputs['step'] to a documented stage. Missing evidence
    remains missing and no model/web/plugin is emulated. Only offline regression
    calls should set allow_test_evidence=True.
    """
    if type(role) is int and 1 <= role <= 8:
        role = f"{role:02d}"
    if not isinstance(role, str) or role not in STEPS:
        raise ValueError("未知角色；请选择 01 至 08。")
    if not isinstance(inputs, Mapping):
        raise TypeError("角色输入必须是字段对象。")
    step = inputs.get("step") or DEFAULT_STEP[role]
    if not isinstance(step, str) or step not in STEPS[role]:
        raise ValueError(f"角色 {role} 不支持该步骤。")
    path, fields, action = STEPS[role][step]
    params = {k: inputs[k] for k in fields if k in inputs and inputs[k] is not None}
    if action is not None:
        params["action"] = action
    if not allow_test_evidence and _looks_like_test(params):
        raise ValueError("收到测试样例或示例来源；正式运行请使用实际检索结果和已确认记录。")

    # The existing route node allows a picked ID embedded in the traffic proposal.
    # For the orchestrator that proposal is not a confirmation: only the explicit
    # transportOptionId from the user's confirmed choice can select an option.
    if role == "05" and "transportPlanJson" in params:
        plan = _plan_object(params["transportPlanJson"])
        if plan and "selectedOptionId" in plan:
            plan["selectedOptionId"] = None
            params["transportPlanJson"] = plan

    result = await _load(path)({k: _as_platform_value(v) for k, v in params.items()})
    if not isinstance(result, dict):
        raise TypeError(f"角色 {role} 的步骤 {step} 没有返回结构化结果。")
    return result
