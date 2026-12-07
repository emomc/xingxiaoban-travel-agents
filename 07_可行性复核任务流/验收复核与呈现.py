"""纯合成证据检查 04→05/06→07→08 的真实工作区脚本；并非旅行建议。"""
from asyncio import run
from copy import deepcopy
import csv
import io
import json
from pathlib import Path
from runpy import run_path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent


def load(rel):
    return run_path(str(ROOT / rel), init_globals={"Args": object, "Output": dict})


def node(rel, **fields):
    def wire(v):
        return json.dumps(v, ensure_ascii=False) if isinstance(v, dict) else v
    return run(load(rel)["main"](SimpleNamespace(params={k: wire(v) for k, v in fields.items()})))


def review(**args):
    result = node("07_可行性复核任务流/核验行程.py", **args)
    return result, json.loads(result["feasibilityJson"])


def present(**args):
    return node("08_行程呈现任务流/呈现研学清单.py", **args)


def test():
    seed = load("04_交通方式比选任务流/验收交通节点.py")
    spot = deepcopy(seed["SPOT"])
    spot["conditions"]["meeting"] = {"at": "2026-11-14T07:30", "location": "示例校门"}
    spot["dayPlans"] = []
    for i, s in enumerate(spot["selectedSpots"], 1):
        sid = f"A{i}"
        start, end, earliest, latest = ("14:00", "15:00", "13:00", "17:00") if i == 1 else ("10:00", "11:00", "09:00", "12:00")
        s.update(spotId=sid, fixedStart=start, fixedEnd=end, activity="完成观察记录", address="测试地址")
        spot["dayPlans"].append({
            "dayIndex": i, "localDate": f"2026-11-{13 + i}", "protectedWindows": [{"type": "lunch", "start": "12:00", "end": "13:00"}],
            "slots": [{"slotId": s["slotId"], "period": "AFTERNOON" if i == 1 else "MORNING", "start": earliest, "end": latest}]})
    transport_result = node("04_交通方式比选任务流/核算交通窗口.py", spotSelectionJson=spot, transportEvidenceJson=seed["EVIDENCE"], schoolNameOrAddress="示例学校东门")
    transport = json.loads(transport_result["transportPlanJson"])
    route_result = node("05_路线规划任务流/整理逐日时间轴.py", spotSelectionJson=spot, transportPlanJson=transport, transportOptionId="T1")
    route = json.loads(route_result["itineraryJson"])
    coverage = {k: {"state": "not_applicable", "reason": "合成测试不发生"} for k in ("lodging", "admission", "insurance", "other")}
    coverage.update(transport={"state": "complete"}, meals={"state": "complete"})
    quote = {"selectedDestination": "包头", "coverage": coverage, "items": [{
        "itemId": "meal", "category": "meals", "name": "=合成餐费", "basis": "per_person", "minAmount": 60,
        "maxAmount": 60, "currency": "CNY", "userQuoteReference": "合成组织者报价"}]}
    budget_result = node("06_预算核算任务流/核算师生团体预算.py", itineraryJson=route, quoteJson=quote)
    budget = json.loads(budget_result["budgetReviewJson"])
    assert budget["status"] == "within_budget", budget
    case = {"spotSelectionJson": spot, "transportPlanJson": transport, "itineraryJson": route, "budgetReviewJson": budget}
    no_evidence, report = review(**case)
    assert no_evidence["status"] == "needs_verification"
    assert any(x["category"] == "booking" and x["status"] == "pending" for x in report["checks"])
    assert any(x["category"] == "return" and x["status"] == "verified" for x in report["checks"])

    evidence = {"venues": [{"spotId": s["spotId"], "date": d["localDate"], "openingStatus": "open",
                            "openStart": "09:00", "openEnd": "17:00", "bookingStatus": "confirmed",
                            "bookingStart": s["fixedStart"], "bookingEnd": s["fixedEnd"], "capacity": 20,
                            "sourceUrl": "https://example.invalid/reservation"}
                           for d, s in zip(spot["dayPlans"], spot["selectedSpots"])],
                "transportCapacity": {"optionId": "T1", "outboundDate": "2026-11-14",
                                      "inboundDate": "2026-11-15", "confirmedSeats": 20,
                                      "sourceUrl": "https://example.invalid/seats"}}
    checked, report = review(**case, verificationEvidenceJson=evidence)
    assert checked["status"] == "reviewed", checked
    rendered = present(**case, feasibilityJson=report)
    assert rendered["status"] == "reviewed_draft" and "待带队老师确认" in rendered["itineraryText"]

    closed, report = review(**case, verificationEvidenceJson={"venues": [
        {"spotId": "A1", "date": "2026-11-14", "openingStatus": "closed", "sourceUrl": "https://example.invalid/notice"}]})
    assert closed["status"] == "conflict" and "当天闭馆" in closed["feasibilityText"]
    output = present(**case, feasibilityJson=report)
    assert output["status"] == "conflict" and "核对用草案" in output["itineraryText"]
    assert "团体总额：4600.00 元" in output["itineraryText"]
    csv_rows = list(csv.reader(io.StringIO(json.loads(output["exportDataJson"])["excelCsv"])))
    assert any(row[4] == "'=合成餐费" for row in csv_rows)

    changed = deepcopy(route)
    changed["studyDirection"] = "新方向"
    stale = present(**dict(case, itineraryJson=changed), feasibilityJson=report)
    assert stale["status"] == "needs_verification" and "重新复核" in stale["itineraryText"] and "当天闭馆" not in stale["itineraryText"]

    late = deepcopy(transport)
    late["options"][0].update(schoolArrivalWithBufferAt=None, schoolArrivalAt=None, returnFeasibility="unknown")
    late["options"][0]["inbound"]["arriveAt"] = late["returnDeadline"]
    stale_route = deepcopy(route)
    stale_route["transportOption"] = late["options"][0]
    _, late_review = review(**dict(case, itineraryJson=stale_route, transportPlanJson=late))
    assert any(x["category"] == "return" and x["status"] == "conflict" for x in late_review["checks"])

    partial_quote = deepcopy(quote)
    partial_quote["coverage"].pop("admission")
    partial_budget_result = node("06_预算核算任务流/核算师生团体预算.py", itineraryJson=route, quoteJson=partial_quote)
    partial_budget = json.loads(partial_budget_result["budgetReviewJson"])
    assert partial_budget["status"] == "pending_quotes"
    subset = present(**dict(case, budgetReviewJson=partial_budget))
    assert "团体总额：待核实" in subset["itineraryText"] and "已知团体小计：4600.00 元" in subset["itineraryText"]

    invalid, _ = review(routePlanJson="broken JSON")
    assert invalid["status"] == "missing_input" and present(itineraryJson="broken JSON")["status"] == "missing_input"
    print("04/05/06 -> 07 -> 08: 7 local scenarios passed")


if __name__ == "__main__":
    test()
