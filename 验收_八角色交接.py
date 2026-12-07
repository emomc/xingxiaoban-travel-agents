"""验证八个角色的本地节点交接；所有候选、场馆、班次和报价均为合成数据。"""

import asyncio
import json
from pathlib import Path
from runpy import run_path
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parent


def load(relative):
    return run_path(str(ROOT / relative), init_globals={"Args": object, "Output": dict})


def node(relative, **fields):
    params = {k: json.dumps(v, ensure_ascii=False) if isinstance(v, dict) else v for k, v in fields.items()}
    return asyncio.run(load(relative)["main"](SimpleNamespace(params=params)))


def main():
    source = {"departCity": "呼和浩特", "destinationIntent": "undecided", "travelDate": "周末",
              "travelDateExact": "2026-11-14", "tripDays": 2, "travelTimeIncluded": True,
              "groupSize": 20, "studentStage": "初中", "budget": "测试预算口径：不支出",
              "budgetLimit": 0, "budgetBasis": "per_person", "returnBy": "周日18点前返校",
              "hardConstraints": ["禁止夜间外出", "周日18点前返校。", "测试预算口径：不支出"], "studyDirection": "动手实践"}
    req_path = "01_需求分析任务流/校验并分流需求.py"
    req = node(req_path, rawRequirements={"requirementsJson": source})
    assert req["nextStage"] == "destination_comparison" and req["selectionJson"] == "", req
    bridge = node("02_目的地比选任务流/承接出行需求.py", requirementsJson=req["requirementsJson"])
    assert bridge["bridgeStatus"] == "ready", bridge
    context = json.loads(bridge["requirementsContextJson"])
    comparison = node("02_目的地比选任务流/合并比选.py", **context["modelConditions"],
                      USER_INTERRUPTER_INPUT="自己填写", studyDirection="动手实践",
                      finalContent={"candidates": [{"city": "包头", "studyAngle": "合成任务甲"}, {"city": "乌兰察布", "studyAngle": "合成任务乙"}]},
                      finalContent_1={"candidates": [{"city": "包头", "studyAngle": "合成任务甲"}]})
    assert comparison["status"] == "ready", comparison
    assert json.loads(comparison["comparisonJson"])["studyDirection"] == "动手实践", comparison
    select = node("02_目的地比选任务流/确认城市.py", comparisonJson=comparison["comparisonJson"], USER_INTERRUPTER_INPUT="包头")
    handoff = node("02_目的地比选任务流/补全选城交接.py", selectionJson=select["selectionJson"], requirementsContextJson=bridge["requirementsContextJson"])
    assert handoff["handoffStatus"] == "ready", handoff
    intake_path = "03_景点筛选任务流/整理筛选需求.py"
    demand = node(intake_path, selectionJson=handoff["handoffSelectionJson"])
    assert demand["requirementStatus"] == "ready", demand
    conditions = json.loads(demand["demandJson"])["conditions"]
    assert conditions["budgetLimit"] == 0 and conditions["budgetBasis"] == "per_person" and conditions["hardConstraints"] == source["hardConstraints"], conditions
    assert conditions["travelTimeIncluded"] is True and conditions["travelDateExact"] == source["travelDateExact"], conditions
    direct = node(req_path, rawRequirements=dict(source, destinationIntent="confirmed", destination="包头", travelTimeIncluded=False))
    assert direct["nextStage"] == "attraction_selection", direct
    changed_budget = node(intake_path, selectionJson=direct["selectionJson"], budget="预算需要重新核对")
    changed_conditions = json.loads(changed_budget["demandJson"])["conditions"]
    assert changed_conditions["travelTimeIncluded"] is False and changed_conditions["budgetLimit"] is None and changed_conditions["budgetBasis"] is None, changed_conditions
    assert changed_conditions["hardConstraints"] == source["hardConstraints"][:-1], changed_conditions

    routine = node("03_景点筛选任务流/校验作息.py", demandJson=demand["demandJson"], routineRaw={
        "protectedWindows": [{"type": t, "start": s, "end": e, "endDayOffset": 0} for t, s, e in
                             (("breakfast", "07:30", "08:30"), ("lunch", "12:00", "13:00"), ("dinner", "17:00", "18:00"))],
        "proposedActivityWindows": [{"period": p, "start": s, "end": e} for p, s, e in (("AM", "09:00", "11:30"), ("PM", "13:00", "17:00"))]})
    assert routine["routineStatus"] == "ready", routine
    slots = node("03_景点筛选任务流/生成活动时段.py", demandJson=demand["demandJson"], routineJson=routine["routineJson"])
    assert slots["slotsStatus"] == "ready", slots
    targets = node("03_景点筛选任务流/校验分时段目标.py", daySlotsJson=slots["daySlotsJson"], targetsRaw={
        "defaults": [{"period": p, "requestedCount": 0} for p in ("AM", "PM", "EVENING")],
        "overrides": [{"dayIndex": d, "period": p, "requestedCount": 1} for d, p in ((1, "PM"), (2, "AM"))]})
    assert targets["targetsStatus"] == "ready", targets
    selection_path = "03_景点筛选任务流/选择与复检.py"
    review = node(selection_path, action="review", slotTargetsJson=targets["slotTargetsJson"], daySlotsJson=slots["daySlotsJson"],
                  choiceMode="自己填写", manualRaw={"items": [{"slotId": "D01-PM", "name": "研学场馆甲", "fixedStart": "14:00", "fixedEnd": "15:00"},
                                                           {"slotId": "D02-AM", "name": "研学场馆乙", "fixedStart": "10:00", "fixedEnd": "11:00"}]})
    spots = node(selection_path, action="confirm", reviewJson=review["reviewJson"], decision="确认每日景点",
                 demandJson=demand["demandJson"], confirmedRoutineJson=slots["confirmedRoutineJson"])
    assert spots["handoffStatus"] == "ready", (review, spots)
    spot = json.loads(spots["spotSelectionJson"])
    assert spot["conditions"] == conditions and spot["selectedDestination"] == "包头", spot

    evidence = load("04_交通方式比选任务流/验收交通节点.py")["EVIDENCE"]
    traffic_path = "04_交通方式比选任务流/核算交通窗口.py"
    traffic = node(traffic_path, spotSelectionJson=spots["spotSelectionJson"], transportEvidenceJson=evidence, schoolNameOrAddress="示例学校东门")
    assert traffic["status"] == "has_verified_windows", traffic
    traffic_data = json.loads(traffic["transportPlanJson"])
    assert traffic_data["conditions"] == conditions and traffic_data["selectedOptionId"] is None
    no_evidence = node(traffic_path, spotSelectionJson=spots["spotSelectionJson"])
    assert no_evidence["status"] == "needs_verification" and json.loads(no_evidence["transportPlanJson"])["options"] == []
    route = node("05_路线规划任务流/整理逐日时间轴.py", spotSelectionJson=spots["spotSelectionJson"], transportPlanJson=traffic["transportPlanJson"], transportOptionId="T1")
    itinerary = json.loads(route["itineraryJson"])
    assert itinerary["conditions"] == conditions and itinerary["selectedDestination"] == "包头" and len(itinerary["days"]) == 2, itinerary
    assert any(day["protectedWindows"] for day in itinerary["days"])
    budget = node("06_预算核算任务流/核算师生团体预算.py", routePlanJson=route["itineraryJson"])
    estimate = json.loads(budget["budgetReviewJson"])
    assert estimate["budgetLimit"] == "0.00" and estimate["budgetBasis"] == "per_person" and not estimate["coverageComplete"], estimate
    inputs = dict(spotSelectionJson=spots["spotSelectionJson"], transportPlanJson=traffic["transportPlanJson"],
                  routePlanJson=route["itineraryJson"], budgetReportJson=budget["budgetReviewJson"])
    feasible = node("07_可行性复核任务流/核验行程.py", **inputs)
    assert feasible["status"] in ("conflict", "needs_verification"), feasible
    hard_checks = [row for row in json.loads(feasible["feasibilityJson"])["checks"] if row["category"] == "hard_constraint"]
    assert len(hard_checks) == 1 and hard_checks[0]["status"] == "pending" and "禁止夜间外出" in hard_checks[0]["message"], hard_checks
    present = node("08_行程呈现任务流/呈现研学清单.py", **inputs, feasibilityJson=feasible["feasibilityJson"])
    assert present["status"] in ("conflict", "needs_verification") and "包头" in present["itineraryText"] and "待核实" in present["itineraryText"], present
    print("01→02→03→04→05→06→07→08: PASS（纯本地合成数据；未调用平台模型或插件）")


if __name__ == "__main__":
    main()
