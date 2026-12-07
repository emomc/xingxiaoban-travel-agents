"""Focused acceptance checks for confirmed natural-language updates."""

import asyncio
import copy
import json
from pathlib import Path

from 主控入口 import run
from 行程状态 import load_state, record_artifact
from 续办修改 import continue_update, propose_update


ROOT = Path(__file__).resolve().parent.parent
SAMPLE = ROOT / "平台总控联动任务流" / "研学行程单_乌兰察布_试运行.json"
SPOTS = ROOT / "outputs" / "联动验收" / "03_景点正例_实际交接.json"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


async def check_preview_and_approval():
    state = load_state(read(SAMPLE))
    old = copy.deepcopy(state)
    update = propose_update(state, "把刚才的预算改成人均不超过450元，其他条件照旧。")
    assert update["status"] == "needs_confirmation"
    assert "500" in update["replyText"] and "450" in update["replyText"]
    assert state == old
    approved = update["confirmation"]
    assert approved["confirmed"] is False
    assert (await continue_update(state, approved, confirmation_text="我还没确认修改"))["state"] == old
    cancelled = await continue_update(state, approved, confirmation_text="取消修改")
    assert cancelled["status"] == "no_change" and cancelled["state"] == old
    changed = await continue_update(state, approved, confirmation_text="确认修改")
    assert changed["state"]["selection"]["conditions"]["budgetLimit"] == 450
    assert changed["state"]["selection"]["conditions"]["groupSize"] == 20
    assert changed["state"]["selection"]["selectedDestination"] == "乌兰察布"
    assert changed["status"] == "needs_input" and changed["dispatch"]["role"] == "03"
    assert (await continue_update(changed["state"], approved, confirmation_text="确认修改"))["status"] == "revision_conflict"
    assert (await continue_update(load_state(read(SAMPLE)), approved, confirmation_text="确认修改"))["status"] == "wrong_trip"
    altered = copy.deepcopy(approved)
    altered["changes"]["conditions"]["budgetLimit"] = 1
    assert (await continue_update(state, altered, confirmation_text="确认修改"))["status"] == "invalid_confirmation"

    for vague in ("预算改成人均450左右", "目的地改成包头或者大同", "出发日期改到12月5日", "出行日期改到2026年2月30日",
                  "预算改成人均450元，人数改成30人", "不要把预算改成450元"):
        assert propose_update(state, vague)["status"] == "needs_clarification", vague
    assert propose_update(state, "预算改成人均500元")["status"] == "no_change"
    assert propose_update(state, "无需修改")["status"] == "no_change"
    assert propose_update(state, "预算改到450元")["confirmation"]["changes"]["conditions"]["budgetBasis"] == "per_person"
    assert propose_update(state, "把总预算改为1.2万元")["confirmation"]["changes"]["conditions"]["budgetLimit"] == 12000
    assert propose_update(state, "改期到下周末")["confirmation"]["changes"]["conditions"]["travelDateExact"] is None


async def check_incremental_replay():
    spots = read(SPOTS)
    selected = {"status": "selected", "selectedDestination": spots["selectedDestination"],
                "studyDirection": spots["studyDirection"], "selectionSource": "candidate", "conditions": spots["conditions"]}
    state = load_state(selected)
    state = record_artifact(state, "spots", spots, expected_revision=state["revision"])
    evidence = {"quoteJson": {"selectedDestination": state["selection"]["selectedDestination"],
                               "groupSize": 20, "items": [{"itemId": "meal-1", "name": "午餐", "category": "meals",
                                                          "basis": "per_person", "currency": "CNY", "minAmount": 60,
                                                          "maxAmount": 60, "userQuoteReference": "离线验收报价"}]}}
    for role in ("04", "05", "06", "07", "08"):
        item = await run(state, evidence=evidence, allow_test_evidence=True)
        assert item["dispatch"]["role"] == role
        state = item["state"]
    original = copy.deepcopy(state)
    budget = propose_update(state, "把预算从人均500改到每人450元")["confirmation"]
    result = await continue_update(state, budget, confirmation_text="确认修改行程", allow_test_evidence=True)
    assert result["status"] == "complete", result["replyText"]
    assert result["executedRoles"] == ["06", "07", "08"]
    assert state == original
    after = result["state"]
    assert after["artifacts"]["route"]["days"] == original["artifacts"]["route"]["days"]
    assert after["artifacts"]["spots"]["selectedSpots"] == original["artifacts"]["spots"]["selectedSpots"]
    assert after["artifacts"]["budget"]["budgetLimit"] == "450.00"
    assert after["artifacts"]["budget"]["knownGroupMin"] == "1200.00"
    assert after["artifacts"]["budget"]["coverageComplete"] is False
    assert "沿用已记录的报价明细" in result["replyText"] and "待核实" in result["replyText"]
    city_and_day = propose_update(after, "把刚才的目的地改成乌兰察布，出发日期推迟两天")
    assert city_and_day["status"] == "needs_confirmation", city_and_day["replyText"]
    changed = await continue_update(after, city_and_day["confirmation"], confirmation_text="确认修改")
    assert changed["status"] == "needs_input" and changed["dispatch"]["role"] == "03"
    assert changed["executedRoles"] == [] and changed["state"]["artifacts"] == {}
    assert changed["state"]["selection"]["selectedDestination"] == "乌兰察布"
    assert changed["state"]["selection"]["conditions"]["travelDateExact"] == "2026-11-16"
    assert changed["state"]["selection"]["conditions"]["budgetLimit"] == 450


async def main():
    await check_preview_and_approval()
    await check_incremental_replay()
    print("PASS: update preview and exact confirmation, isolation, 06–08 replay, city/date invalidation")


if __name__ == "__main__":
    asyncio.run(main())
