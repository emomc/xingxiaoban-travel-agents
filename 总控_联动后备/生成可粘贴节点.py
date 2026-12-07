"""生成超星代码编辑器可直接粘贴的独立节点，不改动来源节点。"""

from pathlib import Path
from runpy import run_path
from textwrap import indent
import json


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
ROLES = {
    "traffic": "04_交通方式比选任务流/核算交通窗口.py",
    "route": "05_路线规划任务流/整理逐日时间轴.py",
    "budget": "06_预算核算任务流/核算师生团体预算.py",
    "review": "07_可行性复核任务流/核验行程.py",
    "present": "08_行程呈现任务流/呈现研学清单.py",
}


COMMON = '''import json
import re


def read(args, key):
    p = getattr(args, "params", args)
    if isinstance(p, dict):
        p = p.get("params", p)
    return p.get(key) if isinstance(p, dict) else getattr(p, key, None)


def object_value(value):
    for _ in range(5):
        if isinstance(value, dict):
            return value
        if not isinstance(value, str) or len(value) > 200_000:
            return {}
        value = value.strip().lstrip("\\ufeff").strip()
        fence = re.fullmatch(r"```(?:json)?\\s*([\\s\\S]*?)\\s*```", value, flags=re.I)
        value = fence[1] if fence else value
        try:
            value = json.loads(value)
        except (ValueError, TypeError, RecursionError):
            if "“" not in value and "”" not in value:
                return {}
            try:
                value = json.loads(value.replace("“", '\"').replace("”", '\"'))
            except (ValueError, TypeError, RecursionError):
                return {}
    return value if isinstance(value, dict) else {}


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def banner(data, message):
    return ("【演示数据，不用于实际出行】\\n" if data.get("demoOnly") is True else "") + message
'''


FIRST = '''async def compute_journey(args):
    data = object_value(read(args, "payload") or read(args, "INNER_trigger_ques"))
    raw_spot = read(args, "spotSelectionJson")
    explicit = raw_spot is not None and (not isinstance(raw_spot, str) or bool(raw_spot.strip()))
    if not data and not explicit:
        return {}, "missing_input", "请传入景点筛选师确认后输出的 spotSelectionJson。"
    spot = object_value(raw_spot) if explicit else object_value(data.get("spotSelectionJson")) if "spotSelectionJson" in data else data
    if "spotSelectionJson" in spot and not spot.get("selectedDestination"):
        spot = object_value(spot["spotSelectionJson"])
    if not spot.get("selectedDestination") or spot.get("selectionConfirmed") is not True or not spot.get("selectedSpots"):
        return data, "missing_selection", "请先确认目的地和每日场馆，再提交景点筛选的交接 JSON。"
    if not spot.get("dayPlans"):
        return data, "missing_day_plans", "缺少逐日时段和餐休，请用景点筛选师的完整交接 JSON。"
    transport = await _make_traffic()({
        **{k: data[k] for k in ("transportEvidenceJson", "schoolNameOrAddress", "outboundDate", "inboundDate", "returnDeadline") if k in data},
        "spotSelectionJson": spot,
    })
    route = await _make_route()({"spotSelectionJson": spot, "transportPlanJson": transport["transportPlanJson"],
                                "transportOptionId": data.get("transportOptionId"), "linkEvidenceJson": data.get("linkEvidenceJson")})
    if not route.get("itineraryJson"):
        return data, route["status"], route["routeText"]
    budget = await _make_budget()({"itineraryJson": route["itineraryJson"], "quoteJson": data.get("quoteJson")})
    bundle = {"schemaVersion": "journey-bundle-v1", "demoOnly": data.get("demoOnly") is True,
              "spotSelectionJson": spot, "transportPlanJson": object_value(transport["transportPlanJson"]),
              "itineraryJson": object_value(route["itineraryJson"]), "budgetReviewJson": object_value(budget.get("budgetReviewJson")),
              "verificationEvidenceJson": object_value(data.get("verificationEvidenceJson")),
              "stageStatus": {"traffic": transport["status"], "route": route["status"], "budget": budget["status"]}}
    summary = "\\n\\n".join((transport["transportText"], route["routeText"], budget["budgetText"]))
    return bundle, "handoff_ready", summary
'''


SECOND = '''async def render_journey(bundle):
    if bundle.get("schemaVersion") != "journey-bundle-v1" or not bundle.get("itineraryJson"):
        return {"status": "missing_input", "journeyJson": "", "exportDataJson": "",
                "itineraryText": "请先连接上一节点的 journeyJson，并检查交通至预算是否成功生成路线。"}
    fields = {key: bundle.get(key) for key in ("spotSelectionJson", "transportPlanJson", "itineraryJson", "budgetReviewJson")}
    review = await _make_review()({**fields, "verificationEvidenceJson": bundle.get("verificationEvidenceJson")})
    result = await _make_present()({**fields, "feasibilityJson": review["feasibilityJson"]})
    bundle = {**bundle, "feasibilityJson": object_value(review["feasibilityJson"]),
              "stageStatus": {**bundle.get("stageStatus", {}), "review": review["status"], "present": result["status"]}}
    return {"status": result["status"], "itineraryText": banner(bundle, result["itineraryText"]),
            "exportDataJson": "" if bundle.get("demoOnly") else result["exportDataJson"], "journeyJson": dump(bundle)}
'''


MAIN_ALL = '''async def main(args: Args) -> Output:
    bundle, state, message = await compute_journey(args)
    if state != "handoff_ready":
        return {"status": state, "journeyJson": "", "exportDataJson": "", "itineraryText": banner(bundle, message)}
    return await render_journey(bundle)
'''

MAIN_FIRST = '''async def main(args: Args) -> Output:
    bundle, state, message = await compute_journey(args)
    return {"status": state, "journeyJson": dump(bundle) if state == "handoff_ready" else "",
            "analysisText": banner(bundle, message)}
'''

MAIN_SECOND = '''async def main(args: Args) -> Output:
    bundle = object_value(read(args, "journeyJson"))
    return await render_journey(bundle)
'''


def generate(name, roles, wrappers):
    sections = ["# 由生成可粘贴节点.py 从真实工作区节点生成。平台代码编辑器直接粘贴整份文件。", COMMON]
    for key in roles:
        code = (ROOT / ROLES[key]).read_text(encoding="utf-8-sig").strip()
        sections.append(f"def _make_{key}():\n" + indent(code, "    ") + "\n\n    return main")
    source = "\n\n\n".join([*sections, *wrappers]) + "\n"
    compile(source, name, "exec")
    path = HERE / name
    path.write_text(source, encoding="utf-8")
    print(f"{name}: {len(source):,} chars / {len(source.encode('utf-8')):,} UTF-8 bytes")


def demo():
    namespace = run_path(str(ROOT / "04_交通方式比选任务流/验收交通节点.py"))
    spot = namespace["SPOT"]
    spot["conditions"].update(meeting={"at": "2026-11-14T07:30", "location": "示例校门"}, budgetLimit=500, budgetBasis="per_person")
    spot["dayPlans"] = []
    for i, s in enumerate(spot["selectedSpots"], 1):
        start, end, earliest, latest = ("14:00", "15:00", "13:00", "17:00") if i == 1 else ("10:00", "11:00", "09:00", "12:00")
        s.update(spotId=f"A{i}", fixedStart=start, fixedEnd=end, activity="完成观察记录", address="合成测试地址")
        spot["dayPlans"].append({"dayIndex": i, "localDate": f"2026-11-{13+i}",
                                 "protectedWindows": [{"type": "lunch", "start": "12:00", "end": "13:00"}],
                                 "slots": [{"slotId": s["slotId"], "period": "PM" if i == 1 else "AM", "start": earliest, "end": latest}]})
    payload = {"demoOnly": True, "spotSelectionJson": spot}
    (HERE / "试运行_仅景点.json").write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    payload.update(transportEvidenceJson=namespace["EVIDENCE"], schoolNameOrAddress="示例学校东门", transportOptionId="T1")
    (HERE / "试运行_含合成交通.json").write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    base = ROOT / "outputs/联动验收"
    spot_fixture, transport_fixture = base / "03_景点正例_粘贴问答.json", base / "04_交通正例_短输入.json"
    if spot_fixture.is_file() and transport_fixture.is_file():
        spot_input = json.loads(spot_fixture.read_text(encoding="utf-8-sig"))
        evidence = json.loads(transport_fixture.read_text(encoding="utf-8-sig"))
        evidence.pop("spotSelectionJson", None)
        joint = {**spot_input, **evidence, "demoOnly": True, "transportOptionId": "T1"}
        (HERE / "试运行_03实际交接至08_粘贴问答.json").write_text(json.dumps(joint, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        primary = ROOT / "平台总控联动任务流/01_需求到选城_合成样例.json"
        if primary.is_file():
            incoming = json.loads(primary.read_text(encoding="utf-8-sig"))
            full = {**incoming, **evidence, "demoOnly": True, "transportOptionId": "T1", "quoteJson": {
                "selectedDestination": "包头", "items": [{"itemId": "demo-meal", "category": "meals", "name": "合成团餐报价",
                    "basis": "per_person", "minAmount": 60, "maxAmount": 60, "currency": "CNY", "userQuoteReference": "合成组织者报价"}]}}
            (HERE / "试运行_八角色联动_粘贴问答.json").write_text(json.dumps(full, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    generate("交通至呈现_单节点.py", ROLES, (FIRST, SECOND, MAIN_ALL))
    generate("交通至预算_节点A.py", ("traffic", "route", "budget"), (FIRST, MAIN_FIRST))
    generate("复核至呈现_节点B.py", ("review", "present"), (SECOND, MAIN_SECOND))
    demo()
