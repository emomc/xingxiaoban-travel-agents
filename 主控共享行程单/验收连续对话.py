"""Exercise the standalone Chaoxing code node with one turn at a time."""

import argparse
import asyncio
import json
from pathlib import Path

from 生成平台节点 import build


HERE = Path(__file__).resolve().parent
FULL_ROLES = "→".join(f"{role:02}" for role in range(1, 9))
ARTIFACTS = {"spots", "transport", "route", "budget", "review", "presentation"}
FIRST_MESSAGE = (
    "我们有20名师生，2026-11-14从呼和浩特出发做文化研学。两天包含往返交通，"
    "人均不超过500元，2026-11-15 18:00前必须返校。研学方向和目的地都还没定，请比较几个城市。"
)
SPOTS = "\n".join((
    "采用建议作息",
    "第1天下午：乌兰察布市博物馆（14:00–15:00）",
    "第2天上午：集宁战役纪念馆（09:00–10:00）",
    "第2天下午：留给返程",
))


async def turn(main, text, previous=None):
    params = {"triggerText": text}
    if previous:
        params = {"userText": text, "conversationStateJson": previous["conversationStateJson"]}
    result = await main({"params": params})
    trip = json.loads(result["tripStateJson"])
    session = json.loads(result["conversationStateJson"])
    assert session["trip"] == trip, "会话携带的行程单与节点输出不同步"
    assert session["phase"] == result["phase"]
    if previous:
        prior_trip = json.loads(previous["tripStateJson"])
        assert trip["tripId"] == prior_trip["tripId"], "同一对话生成了不同的行程单"
        assert trip["revision"] >= prior_trip["revision"], "行程单版本回退"
    return result, trip


def assert_draft(trip, budget):
    artifacts = trip["artifacts"]
    assert set(artifacts) == ARTIFACTS
    assert artifacts["spots"]["selectionConfirmed"] is True
    assert artifacts["transport"]["selectedOptionId"] is None
    assert artifacts["route"]["status"] == "draft_needs_verification"
    assert artifacts["budget"]["budgetLimit"] == f"{budget}.00"
    assert artifacts["budget"]["coverageComplete"] is False
    assert artifacts["review"]["status"] == "needs_verification"
    assert artifacts["presentation"]["status"] == "needs_verification"


async def check_natural_conversation(main):
    opening, trip = await turn(main, FIRST_MESSAGE)
    assert opening["phase"] == "intake" and opening["completedRoles"] == "01→02"
    assert "最想探究什么" in opening["replyText"]
    conditions = trip["selection"]["conditions"]
    assert conditions["departCity"] == "呼和浩特"
    assert conditions["travelDateExact"] == "2026-11-14"
    assert conditions["tripDays"] == 2 and conditions["travelTimeIncluded"] is True
    assert conditions["groupSize"] == 20 and conditions["budgetLimit"] == 500
    assert conditions["returnBy"] == "2026-11-15 18:00前必须返校"

    compare, _ = await turn(main, "红色文化", opening)
    assert compare["phase"] == "intake" and "乌兰察布" in compare["replyText"]
    assert "https://" in compare["replyText"] and "待核实" in compare["replyText"]
    selected, trip = await turn(main, "乌兰察布", compare)
    assert selected["phase"] == "spots_input" and selected["completedRoles"] == "01→02→03"
    assert trip["selection"]["selectedDestination"] == "乌兰察布"
    assert trip["selection"]["selectionSource"] == "candidate"
    assert trip["selection"]["studyDirection"] == "红色文化"
    assert trip["selection"]["conditions"] == conditions

    preview, trip = await turn(main, SPOTS, selected)
    assert preview["phase"] == "spots_confirm" and not trip["artifacts"]
    confirmed, original = await turn(main, "确认每日景点", preview)
    assert confirmed["phase"] == "followup" and confirmed["completedRoles"] == FULL_ROLES
    assert "待核实" in confirmed["replyText"] and "逐日安排" in confirmed["replyText"]
    assert_draft(original, 500)

    proposal, trip = await turn(main, "把刚才的预算改成人均不超过450元，其他条件照旧。", confirmed)
    assert proposal["phase"] == "update_confirm" and trip == original
    revised, trip = await turn(main, "确认修改", proposal)
    assert revised["phase"] == "followup"
    assert_draft(trip, 450)
    assert trip["revision"] > original["revision"]
    assert trip["selection"]["conditions"]["budgetLimit"] == 450
    assert trip["selection"]["conditions"]["groupSize"] == 20
    assert trip["artifacts"]["spots"]["selectedSpots"] == original["artifacts"]["spots"]["selectedSpots"]
    assert trip["artifacts"]["route"]["days"] == original["artifacts"]["route"]["days"]

    summary, same_trip = await turn(main, "查看行程单", revised)
    assert same_trip == trip and "450元" in summary["replyText"] and "乌兰察布" in summary["replyText"]
    switch, unchanged = await turn(main, "改去包头", summary)
    assert switch["phase"] == "update_confirm" and unchanged == trip
    reroute, new_city = await turn(main, "确认修改", switch)
    assert reroute["phase"] == "spots_input" and new_city["selection"]["selectedDestination"] == "包头"
    assert not new_city["artifacts"] and new_city["selection"]["conditions"]["budgetLimit"] == 450

    closed, _ = await turn(main, "结束研学规划", reroute)
    assert closed["status"] == "finished" and closed["phase"] == "closed"
    old_messages = json.loads(closed["conversationStateJson"])["messages"]
    assert [message["text"] for message in old_messages if message["role"] == "user"][0] == FIRST_MESSAGE
    fresh, other_trip = await turn(main, "查看行程单")
    assert other_trip["tripId"] != new_city["tripId"] and not fresh["completedRoles"]
    assert other_trip["selection"]["selectedDestination"] is None
    assert other_trip["selection"]["conditions"]["budgetLimit"] is None


async def check_filled_sheet(main):
    sheet = (HERE / "研学行程单_乌兰察布_访客样例.txt").read_text(encoding="utf-8")
    opened, trip = await turn(main, sheet)
    assert opened["phase"] == "spots_input" and "已读取你填好的行程单" in opened["replyText"]
    assert trip["selection"]["selectedDestination"] == "乌兰察布"
    assert trip["selection"]["conditions"]["budgetLimit"] == 450
    preview, trip = await turn(main, SPOTS, opened)
    assert preview["phase"] == "spots_confirm" and not trip["artifacts"]
    result, trip = await turn(main, "确认每日景点", preview)
    assert result["phase"] == "followup" and result["completedRoles"] == "03→04→05→06→07→08"
    assert_draft(trip, 450)


async def verify(code):
    namespace = {"Args": object, "Output": dict}
    exec(compile(code, "平台连续对话代码节点.txt", "exec"), namespace)
    await check_natural_conversation(namespace["main"])
    print("PASS: ordinary opening, roles 01-08, confirmed changes and session isolation")
    await check_filled_sheet(namespace["main"])
    print("PASS: confirmed sheet shortcut, spot approval and evidence-pending draft")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--packaged", action="store_true", help="Verify the exact code file prepared for upload")
    args = parser.parse_args()
    code = ((HERE / "平台连续对话代码节点.txt").read_text(encoding="utf-8")
            if args.packaged else build(full=True, dialog=True))
    asyncio.run(verify(code))
