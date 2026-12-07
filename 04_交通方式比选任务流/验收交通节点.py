"""纯合成证据用于测试代码。此处时刻、站名与链接均非真实出行信息。"""

from asyncio import run
from copy import deepcopy
import json
from pathlib import Path
from runpy import run_path
from types import SimpleNamespace


SPOT = {
    "schemaVersion": "spot-selection-v2", "selectedDestination": "包头", "studyDirection": "动手实践",
    "selectionConfirmed": True,
    "conditions": {"departCity": "呼和浩特", "travelDateExact": "2026-11-14", "travelDate": "周末", "tripDays": "2",
                   "travelTimeIncluded": "包含", "groupSize": "20", "budget": "人均不超过500元", "returnBy": "周日18点前返校"},
    "selectedSpots": [{"slotId": "D01-PM", "name": "研学场馆甲"}, {"slotId": "D02-AM", "name": "研学场馆乙"}],
}

EVIDENCE = {"options": [{
    "mode": "铁路加接驳（合成试例）",
    "outbound": {"fromCity": "呼和浩特市", "toCity": "包头市", "fromName": "出发站甲", "toName": "到达站甲",
                 "departAt": "2026-11-14T08:00", "arriveAt": "2026-11-14T09:15", "serviceLabel": "示例去程",
                 "sourceUrl": "https://example.invalid/outbound"},
    "inbound": {"fromCity": "包头市", "toCity": "呼和浩特市", "fromName": "出发站乙", "toName": "到达站乙",
                "departAt": "2026-11-15T15:00", "arriveAt": "2026-11-15T16:15", "serviceLabel": "示例返程",
                "sourceUrl": "https://example.invalid/inbound"},
    "firstActivityName": "研学场馆甲", "lastActivityName": "研学场馆乙",
    "arrivalToFirstActivity": {"fromName": "到达站甲", "toName": "研学场馆甲", "minutes": 30,
                               "sourceUrl": "https://example.invalid/transfer-1"},
    "lastActivityToDeparture": {"fromName": "研学场馆乙", "toName": "出发站乙", "minutes": 35,
                                "sourceUrl": "https://example.invalid/transfer-2"},
    "arrivalToSchool": {"fromName": "到达站乙", "toName": "示例学校东门", "minutes": 45,
                        "sourceUrl": "https://example.invalid/transfer-3"},
    "boardingBuffer": {"minutes": 25, "providedByOrganizer": True, "basis": "试例约定提前 25 分钟到站"},
    "schoolBuffer": {"minutes": 20, "providedByOrganizer": True, "basis": "试例约定预留 20 分钟返校缓冲"},
    "transportQuote": {"amount": 170, "basis": "per_person", "scope": "双向铁路及接驳的合成报价",
                       "sourceUrl": "https://example.invalid/quote"},
    "navigationUrls": ["https://example.invalid/navigation"],
}]}


def trial(spot=SPOT, evidence=EVIDENCE, **override):
    func = run_path(str(Path(__file__).with_name("核算交通窗口.py")), init_globals={"Args": object, "Output": dict})["main"]
    values = {"spotSelectionJson": json.dumps({"spotSelectionJson": json.dumps(spot)}),
              "transportEvidenceJson": json.dumps(evidence), "schoolNameOrAddress": "示例学校东门"}
    values.update(override)
    result = run(func(SimpleNamespace(params=values)))
    assert set(result) == {"transportPlanJson", "transportText", "status"}
    return json.loads(result["transportPlanJson"]), result["transportText"]


def verify():
    plan, text = trial()
    opt = plan["options"][0]
    assert plan["status"] == "has_verified_windows" and plan["returnDeadline"] == "2026-11-15T18:00"
    assert opt["firstActivityNotBefore"] == "2026-11-14T09:45" and opt["lastActivityEndBy"] == "2026-11-15T14:00"
    assert opt["schoolArrivalAt"] == "2026-11-15T17:00" and opt["schoolArrivalWithBufferAt"] == "2026-11-15T17:20"
    assert opt["returnFeasibility"] == "fits" and opt["usableForRouting"] is True and plan["selectedOptionId"] is None
    assert plan["spotSelection"] == SPOT and opt["transportQuote"]["basis"] == "per_person" and "团体余量" in text
    assert "https://example.invalid/navigation" not in opt["sourceUrls"]

    late = deepcopy(EVIDENCE)
    late["options"][0]["inbound"]["arriveAt"] = "2026-11-15T16:55"
    plan, text = trial(evidence=late)
    assert plan["options"][0]["schoolArrivalAt"] == "2026-11-15T17:40" and plan["options"][0]["schoolArrivalWithBufferAt"] == "2026-11-15T18:00"
    assert plan["status"] == "needs_verification" and plan["options"][0]["returnFeasibility"] == "too_late" and "晚于" in text

    plan, text = trial(schoolNameOrAddress="")
    assert plan["status"] == "needs_verification" and plan["options"][0]["schoolArrivalAt"] is None
    assert plan["options"][0]["returnFeasibility"] == "unknown" and "校名" in text

    unknown = deepcopy(SPOT)
    unknown["conditions"]["travelDateExact"] = None
    plan, text = trial(spot=unknown)
    assert plan["outboundDate"] is None and plan["returnDeadline"] is None and "具体日期" in text
    assert not plan["options"][0]["outbound"] and not plan["options"][0]["inbound"]

    bad = deepcopy(EVIDENCE)
    bad["options"][0]["arrivalToSchool"]["sourceUrl"] = "https://example.invalid/navigation"
    bad["options"][0]["outbound"]["toCity"] = "大同"
    plan, _ = trial(evidence=bad)
    assert plan["options"][0]["outbound"] is None and plan["options"][0]["schoolArrivalAt"] is None
    assert plan["options"][0]["returnFeasibility"] == "unknown"

    no_evidence, text = trial(transportEvidenceJson="broken JSON")
    assert no_evidence["options"] == [] and no_evidence["status"] == "needs_verification" and "没有足以核算" in text

    separate = deepcopy(SPOT)
    separate["conditions"]["travelTimeIncluded"] = False
    plan, _ = trial(spot=separate, outboundDate="2026-11-14", inboundDate="2026-11-15")
    assert plan["options"][0]["returnFeasibility"] == "fits" and not plan["options"][0]["usableForRouting"]
    assert plan["options"][0]["firstActivityNotBefore"] is None and plan["options"][0]["lastActivityEndBy"] is None

    bad_deadline = deepcopy(SPOT)
    bad_deadline["conditions"]["returnBy"] = "周六18点前返校"
    plan, _ = trial(spot=bad_deadline)
    assert plan["returnDeadline"] is None and plan["options"][0]["returnFeasibility"] == "unknown"

    same_city = deepcopy(SPOT)
    same_city["selectedDestination"] = "呼和浩特市"
    plan, text = trial(spot=same_city)
    assert plan["options"] == [] and "同城" in text

    unconfirmed = deepcopy(SPOT)
    unconfirmed["selectionConfirmed"] = False
    plan, _ = trial(spot=unconfirmed)
    assert plan["options"][0]["returnFeasibility"] == "fits" and not plan["options"][0]["usableForRouting"]

    direct_spot, _ = trial(spotSelectionJson=json.dumps(SPOT), transportEvidenceJson=None)
    assert direct_spot["spotSelection"] == SPOT and direct_spot["status"] == "needs_verification"

    spot_without_date = deepcopy(SPOT)
    spot_without_date["conditions"]["travelDateExact"] = None
    envelope = json.dumps({"output": json.dumps({
        "spotSelectionJson": json.dumps(spot_without_date), "transportEvidenceJson": EVIDENCE,
        "schoolNameOrAddress": "示例学校东门", "outboundDate": "2026-11-14", "inboundDate": "2026-11-15",
        "returnDeadline": "2026-11-15T18:00",
    })})
    plan, _ = trial(spotSelectionJson=envelope, transportEvidenceJson="", schoolNameOrAddress=None)
    assert plan["spotSelection"] == spot_without_date and plan["status"] == "has_verified_windows"
    assert plan["options"][0]["schoolArrivalWithBufferAt"] == "2026-11-15T17:20"
    assert (plan["outboundDate"], plan["inboundDate"], plan["returnDeadline"]) == ("2026-11-14", "2026-11-15", "2026-11-15T18:00")

    plan, _ = trial(spotSelectionJson=envelope, transportEvidenceJson='{"options":[]}', schoolNameOrAddress="示例学校西门",
                    outboundDate="2026-11-13", inboundDate="2026-11-16", returnDeadline="2026-11-16T19:00")
    assert plan["options"] == [] and plan["schoolNameOrAddress"] == "示例学校西门"
    assert (plan["outboundDate"], plan["inboundDate"], plan["returnDeadline"]) == ("2026-11-13", "2026-11-16", "2026-11-16T19:00")

    for raw in (json.dumps(SPOT), envelope):
        # 复现问答编辑器替换分隔引号，包含转义嵌套 JSON。
        parts = raw.split('"')
        smart = parts[0] + "".join(("“" if i % 2 else "”") + part for i, part in enumerate(parts[1:], 1))
        direct, _ = trial(spotSelectionJson=raw, transportEvidenceJson="", schoolNameOrAddress=None)
        recovered, _ = trial(spotSelectionJson=smart, transportEvidenceJson="", schoolNameOrAddress=None)
        assert recovered == direct

    valid = deepcopy(SPOT)
    valid["studyDirection"] = "观察“青铜铸造”工艺"
    plan, _ = trial(spotSelectionJson=json.dumps(valid, ensure_ascii=False))
    assert plan["spotSelection"] == valid
    print("交通节点 16 种场景通过，包括单字段交接、显式覆盖、问答弯引号和合法 JSON 原文保留。")


if __name__ == "__main__":
    verify()
