"""Run all specialist stages inside one conversation, with explicit confirmations."""

import json
import re

from 行程状态 import StateError, load_state, record_artifact
from 主控入口 import _object, _param, _start_sheet, _run_after_spots, trip_summary, run
from 续办需求选城 import resume_intake
from 续办修改 import continue_update, propose_update
from 续办景点 import MANUAL_REQUEST, resume_manual


SESSION_SCHEMA = "trip-conversation-v1"
MAX_TURNS = 40
END_WORDS = {"结束研学规划", "结束本次规划", "结束规划"}
UPDATE_WORDS = {"确认修改", "确认修改行程"}

_INNER_MONGOLIA_STARTERS = (
    {"city": "呼和浩特", "studyAngle": "比较大青山自然教育活动如何用观察记录理解山地生态。",
     "sourceUrl": "https://daqingshan.net.cn/details?article_id=4722"},
    {"city": "包头", "studyAngle": "对比工业遗产与博物馆展示，讨论包头制造如何改变城市。",
     "sourceUrl": "https://www.baotou.gov.cn/ywdt/ywdt_btdt/202605/t20260519_909872.html"},
    {"city": "乌兰察布", "studyAngle": "用实物和史料对照，探究集宁战役及当地的红色历史。",
     "sourceUrl": "https://jsj.ulvc.edu.cn/info/1011/1897.htm"},
)


def _starter_evidence(session, supplied):
    if supplied:
        return supplied
    c = session["trip"]["selection"]["conditions"]
    if c.get("departCity", "") in ("呼和浩特", "呼和浩特市", "呼市"):
        return {"verified": True, "themeCandidates": {"candidates": list(_INNER_MONGOLIA_STARTERS)}}
    return None


def _unpack(raw):
    previous = _object(raw)
    if not previous:
        return {"schema": SESSION_SCHEMA, "phase": "intake", "trip": load_state(),
                "draft": "", "manual": "", "token": "", "proposal": None,
                "messages": [], "completedRoles": [], "itinerary": ""}
    if previous.get("schema") != SESSION_SCHEMA or previous.get("phase") not in {
        "intake", "spots_input", "spots_confirm", "followup", "update_confirm", "closed"
    }:
        raise ValueError("无法接续这次研学对话，请重新打开行程单。")
    previous["trip"] = load_state(previous["trip"])
    return previous


def _note_roles(session, roles):
    for role in roles:
        if role in ("01", "02", "03", "04", "05", "06", "07", "08") and role not in session["completedRoles"]:
            session["completedRoles"].append(role)


def _flat(value):
    return str(value or "").strip().rstrip("。！!；;").strip()


def _answer(session, message, reply):
    if message:
        session["messages"].append({"role": "user", "text": message})
    if reply:
        session["messages"].append({"role": "assistant", "text": reply})
    return {"status": "finished" if session["phase"] == "closed" else "continue",
            "phase": session["phase"], "replyText": reply,
            "tripStateJson": json.dumps(session["trip"], ensure_ascii=False, separators=(",", ":")),
            "conversationStateJson": json.dumps(session, ensure_ascii=False, separators=(",", ":")),
            "completedRoles": "→".join(session["completedRoles"])}


async def _ready_for_spots(session, intro=""):
    result = await run(session["trip"], requested="03")
    session["trip"] = result["state"]
    if result["dispatch"].get("status") != "ready" or result["result"].get("requirementStatus") != "ready":
        session["phase"] = "intake"
        return result["replyText"]
    session["phase"] = "spots_input"
    summary = trip_summary(session["trip"])
    return "\n\n".join(filter(None, (intro, f"本次研学行程单\n{summary}", result["replyText"])))


def _make_followup(session, text):
    session["phase"] = "followup"
    session["itinerary"] = text
    return text + "\n\n要调整，可以直接说「把预算改成人均不超过450元」或「改去包头」。也可以回复「查看行程单」或「结束研学规划」。"


async def _commit_spots(session, evidence):
    outcome = await resume_manual(session["trip"], session["manual"],
                                  confirmation_text="确认每日景点", preview_token=session["token"])
    if outcome["status"] != "confirmed":
        session["phase"] = "spots_input"
        return outcome["replyText"]
    session["trip"] = record_artifact(session["trip"], "spots", outcome["spotSelectionJson"],
                                       expected_revision=session["trip"]["revision"])
    _note_roles(session, ["03"])
    combined = await _run_after_spots(session["trip"], evidence, outcome["replyText"])
    session["trip"] = load_state(combined["tripStateJson"])
    _note_roles(session, _object(combined["roleResultJson"]).get("completedRoles", {}))
    return _make_followup(session, combined["replyText"])


def _show_summary(session):
    summary = trip_summary(session["trip"])
    return "这次对话的行程单：\n" + summary if summary else "这次对话还没有确认出行条件。"


async def handle_message(args):
    session = _unpack(_param(args, "conversationStateJson"))
    seeded = bool(_param(args, "conversationStateJson"))
    evidence = _object(_param(args, "evidenceJson"))
    text = _param(args, "userText" if seeded else "triggerText")
    text = text.strip() if isinstance(text, str) else ""
    action = _flat(text)
    if action in END_WORDS or session["phase"] == "closed" or len(session["messages"]) >= MAX_TURNS * 2:
        session["phase"] = "closed"
        return _answer(session, text, "这次研学规划已结束。已生成的草案可在本次聊天中查看。")
    if len(text) > 30000:
        return _answer(session, "", "这条消息太长。请只发这次出行的条件或你想修改的部分。")
    if not seeded:
        raw = _start_sheet(args)
        if raw:
            session["trip"] = load_state(raw)
            if session["trip"]["selection"].get("selectedDestination"):
                reply = await _ready_for_spots(session, "已读取你填好的行程单。")
                return _answer(session, text, reply)
        text = re.sub(r"^(?:打开研学行程单|开始研学规划|使用已确认行程继续研学规划)\s*[：:，,]?\s*", "", text)
    phase = session["phase"]
    if action in {"查看行程单", "查看已确认行程", "刚才的出行条件"}:
        return _answer(session, text, _show_summary(session))
    if action in {"查看方案", "看刚才的方案", "看研学清单"} and session["itinerary"]:
        return _answer(session, text, session["itinerary"])
    if phase == "intake":
        starter = _starter_evidence(session, evidence.get("destinationCandidates"))
        outcome = await resume_intake(session["trip"], text, previous_draft=session["draft"],
                                      candidate_evidence=starter)
        session["trip"] = outcome["state"]
        session["draft"] = outcome.get("intakeDraftJson", "")
        _note_roles(session, outcome.get("executedRoles", ()))
        if outcome["nextRole"] == "03":
            city = session["trip"]["selection"]["selectedDestination"]
            return _answer(session, text, await _ready_for_spots(session, f"已记录目的地：{city}。"))
        if outcome["status"] == "choose_city" and starter and not evidence.get("destinationCandidates"):
            listed = {str(option.get("text")) for option in outcome.get("cityOptions", ()) if isinstance(option, dict)}
            sources = [f"{x['city']}：{x['sourceUrl']}" for x in _INNER_MONGOLIA_STARTERS if x["city"] in listed]
            if sources:
                outcome["replyText"] += "\n\n研学主题资料（往返、费用与预约另核）：\n" + "\n".join(sources)
        return _answer(session, text, outcome["replyText"])
    if phase == "update_confirm":
        if action in {"取消修改", "不改了", "保留原方案"}:
            session["proposal"] = None
            session["phase"] = "followup" if session["itinerary"] else ("spots_confirm" if session["token"] else "spots_input")
            return _answer(session, text, "已取消修改。原行程单和已确认的安排保持不变。")
        if action in UPDATE_WORDS:
            outcome = await continue_update(session["trip"], session["proposal"], confirmation_text=action,
                                            evidence=evidence)
            session["proposal"] = None
            session["trip"] = outcome["state"]
            _note_roles(session, outcome.get("executedRoles", ()))
            if (outcome.get("dispatch") or {}).get("role") == "03":
                session["manual"] = session["token"] = session["itinerary"] = ""
                return _answer(session, text, await _ready_for_spots(session, outcome["replyText"]))
            return _answer(session, text, _make_followup(session, outcome["replyText"]))
    if phase in {"followup", "spots_input", "spots_confirm", "update_confirm"}:
        proposed = propose_update(session["trip"], text)
        if proposed["status"] == "needs_confirmation":
            session["phase"] = "update_confirm"
            session["proposal"] = proposed["confirmation"]
            return _answer(session, text, proposed["replyText"])
        if proposed["status"] == "needs_clarification" and re.search(r"改|调整|换", action):
            return _answer(session, text, proposed["replyText"])
    if phase == "spots_confirm" and action == "确认每日景点":
        return _answer(session, text, await _commit_spots(session, evidence))
    if phase in {"spots_input", "spots_confirm"}:
        outcome = await resume_manual(session["trip"], text)
        if outcome["status"] == "needs_confirmation":
            session["phase"] = "spots_confirm"
            session["manual"] = text
            session["token"] = outcome["previewToken"]
        else:
            session["phase"] = "spots_input"
            session["manual"] = session["token"] = ""
        return _answer(session, text, outcome["replyText"])
    if phase == "update_confirm":
        return _answer(session, text, "请回复「确认修改」或「取消修改」；也可以重新说明想改哪项。")
    return _answer(session, text, "我还保留着这趟行程。你可以改预算、日期或城市，也可以回复「查看行程单」「查看方案」或「结束研学规划」。")


async def dialog_platform_main(args):
    try:
        return await handle_message(args)
    except (StateError, ValueError, TypeError, KeyError) as exc:
        session = _unpack(None)
        session["phase"] = "closed"
        return _answer(session, "", "本次对话未能接续：" + str(exc))
