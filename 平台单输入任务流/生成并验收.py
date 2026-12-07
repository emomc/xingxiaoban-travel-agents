"""生成可独立粘贴的代码节点，并用合成数据比较原脚本与适配版。"""
from asyncio import run
from copy import deepcopy
import json
from itertools import cycle
from pathlib import Path
from runpy import run_path
from types import SimpleNamespace


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
ROLES = {
    "05_路线规划": (
        "05_路线规划任务流/整理逐日时间轴.py",
        ("spotSelectionJson", "attractionPlanJson", "transportPlanJson", "transportOptionId", "linkEvidenceJson"),
        ("status", "routeText", "itineraryJson"),
    ),
    "06_预算核算": (
        "06_预算核算任务流/核算师生团体预算.py",
        ("itineraryJson", "routePlanJson", "quoteJson"),
        ("status", "budgetText", "budgetReviewJson"),
    ),
    "07_可行性复核": (
        "07_可行性复核任务流/核验行程.py",
        ("itineraryJson", "routePlanJson", "transportPlanJson", "spotSelectionJson",
         "budgetReviewJson", "budgetReportJson", "verificationEvidenceJson"),
        ("status", "feasibilityText", "feasibilityJson"),
    ),
    "08_行程呈现": (
        "08_行程呈现任务流/呈现研学清单.py",
        ("itineraryJson", "routePlanJson", "transportPlanJson", "spotSelectionJson",
         "budgetReviewJson", "budgetReportJson", "feasibilityJson"),
        ("status", "itineraryText", "exportDataJson"),
    ),
}

ADAPTER = r'''
def _handoff_merge(args, fields):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and isinstance(params.get("params"), dict):
        params = params["params"]

    def read(name):
        return params.get(name) if isinstance(params, dict) else getattr(params, name, None)

    envelope = read("handoffJson")
    if isinstance(envelope, str):
        envelope = envelope.strip().lstrip("\ufeff")
        try:
            envelope = json.loads(envelope)
        except (TypeError, ValueError):
            # 超星对话框可能把 JSON 的双引号排版成 U+201C/U+201D。
            try:
                envelope = json.loads(envelope.translate({0x201C: 0x22, 0x201D: 0x22}))
            except (TypeError, ValueError):
                return args
    if not isinstance(envelope, dict):
        return args
    merged = {}
    for name in fields:
        explicit = read(name)
        if explicit is None or (isinstance(explicit, str) and not explicit.strip()):
            if name in envelope:
                merged[name] = envelope[name]
        else:
            merged[name] = explicit
    return merged


'''


def read_node(path):
    return run_path(str(ROOT / path), init_globals={"Args": object, "Output": dict})


def invoke(path, **fields):
    return run(read_node(path)["main"](SimpleNamespace(params=fields)))


def make_fixtures():
    seed = read_node("04_交通方式比选任务流/验收交通节点.py")
    spot = deepcopy(seed["SPOT"])
    spot["studyDirection"] = "合成测试“动手实践”"
    spot["dayPlans"] = []
    for i, s in enumerate(spot["selectedSpots"], 1):
        start, end, earliest, latest = ("14:00", "15:00", "13:00", "17:00") if i == 1 else ("10:00", "11:00", "09:00", "12:00")
        s.update(spotId=f"A{i}", fixedStart=start, fixedEnd=end, activity="完成合成观察记录", address="合成地址")
        spot["dayPlans"].append({
            "dayIndex": i, "localDate": f"2026-11-{13 + i}",
            "protectedWindows": [{"type": "lunch", "start": "12:00", "end": "13:00"}],
            "slots": [{"slotId": s["slotId"], "period": "AFTERNOON" if i == 1 else "MORNING", "start": earliest, "end": latest}],
        })
    transport_result = invoke("04_交通方式比选任务流/核算交通窗口.py", spotSelectionJson=spot)
    transport = json.loads(transport_result["transportPlanJson"])
    route_args = {"spotSelectionJson": spot, "transportPlanJson": transport}
    route_result = invoke(ROLES["05_路线规划"][0], **route_args)
    route = json.loads(route_result["itineraryJson"])
    budget_args = {"itineraryJson": route, "quoteJson": {
        "selectedDestination": "包头", "items": [
            {"itemId": "sample", "category": "meals", "name": "合成测试餐费", "basis": "per_person",
             "minAmount": 60, "maxAmount": 60, "currency": "CNY", "userQuoteReference": "仅供软件验收"},
        ],
    }}
    budget_result = invoke(ROLES["06_预算核算"][0], **budget_args)
    budget = json.loads(budget_result["budgetReviewJson"])
    review_args = {**route_args, "itineraryJson": route, "budgetReviewJson": budget}
    review_result = invoke(ROLES["07_可行性复核"][0], **review_args)
    presentation_args = {**review_args, "feasibilityJson": json.loads(review_result["feasibilityJson"])}
    return [route_args, budget_args, review_args, presentation_args]


def quick_fixtures():
    spot = {
        "selectedDestination": "包头", "selectionConfirmed": True, "studyDirection": "合成动手实践",
        "conditions": {"groupSize": "20", "tripDays": "1", "departCity": "呼和浩特"},
        "dayPlans": [{"dayIndex": 1, "localDate": "2026-11-14",
                      "slots": [{"slotId": "D01-AM", "period": "MORNING", "start": "09:00", "end": "11:00"}]}],
        "selectedSpots": [{"slotId": "D01-AM", "spotId": "A1", "name": "合成测试场馆",
                           "fixedStart": "09:30", "fixedEnd": "10:30", "activity": "完成观察记录"}],
    }
    route = {
        "selectedDestination": "包头",
        "conditions": {"groupSize": "20", "budgetLimit": 500, "budgetBasis": "per_person"},
        "days": [{"dayIndex": 1, "localDate": "2026-11-14", "timeline": [
            {"slotId": "D01-AM", "period": "MORNING", "activities": [
                {"spotId": "A1", "name": "合成测试场馆", "start": "09:30", "end": "10:30"},
            ]},
        ]}],
    }
    quote = {"items": [{"itemId": "sample", "name": "合成测试餐费", "category": "meals",
                        "basis": "per_person", "minAmount": 60, "maxAmount": 60,
                        "currency": "CNY", "userQuoteReference": "软件验收样例"}]}
    return [{"spotSelectionJson": spot}, {"itineraryJson": route, "quoteJson": quote},
            {"itineraryJson": route}, {"itineraryJson": route}]


def generate():
    signature = "async def main(args: Args) -> Output:\n"
    for (name, (original, fields, outputs)), fixture, quick in zip(ROLES.items(), make_fixtures(), quick_fixtures()):
        source = (ROOT / original).read_text(encoding="utf-8-sig")
        assert source.count(signature) == 1
        target = HERE / (name + "_代码节点.py")
        target.write_text(source.replace(signature, ADAPTER + signature + f"    args = _handoff_merge(args, {fields!r})\n"),
                          encoding="utf-8")
        relative = target.relative_to(ROOT)
        normal = invoke(original, **fixture)
        assert set(normal) == set(outputs) and all(isinstance(x, str) for x in normal.values())
        assert normal["status"] != "missing_input", (name, normal)
        payload = json.dumps(fixture, ensure_ascii=False, separators=(",", ":"))
        replacements = cycle("“”")
        smart_payload = "".join(next(replacements) if c == '"' else c
                                for c in json.dumps(fixture, ensure_ascii=True, separators=(",", ":")))
        # 标准 JSON 中有真正的中文引号，不能被适配器改写。
        assert invoke(relative, handoffJson=payload) == normal
        assert invoke(relative, handoffJson=smart_payload) == normal
        assert invoke(relative, handoffJson=payload, **fixture) == normal
        assert invoke(relative, handoffJson="invalid", **fixture) == normal
        assert invoke(relative, handoffJson="invalid") == invoke(original)
        merged = read_node(relative)["_handoff_merge"]({"handoffJson": '{"x":"from JSON","y":true}', "x": "explicit", "y": False},
                                                        ("x", "y"))
        assert merged == {"x": "explicit", "y": False}
        (HERE / (name + "_试运行.json")).write_text(payload + "\n", encoding="utf-8")
        quick_payload = json.dumps(quick, ensure_ascii=False, separators=(",", ":"))
        quick_result = invoke(relative, handoffJson=quick_payload)
        assert quick_result["status"] == normal["status"], (name, quick_result)
        assert len(quick_payload) < 650
        (HERE / (name + "_快速试运行.json")).write_text(quick_payload + "\n", encoding="utf-8")
        print(f"{name}: {normal['status']} (plain, smart quotes, direct inputs, malformed)")


if __name__ == "__main__":
    generate()
