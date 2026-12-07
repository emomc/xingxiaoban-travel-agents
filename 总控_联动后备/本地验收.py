"""确认单节点与拆分节点一致，并以 03 实际输出代替预先写好的场馆交接。"""

import asyncio
import json
from pathlib import Path
from runpy import run_path


HERE = Path(__file__).resolve().parent


def script(path):
    return run_path(str(path), init_globals={"Args": object, "Output": dict})["main"]


async def check():
    all_roles = script(HERE / "交通至呈现_单节点.py")
    calculate = script(HERE / "交通至预算_节点A.py")
    render = script(HERE / "复核至呈现_节点B.py")
    for name in ("试运行_仅景点.json", "试运行_含合成交通.json"):
        raw = (HERE / name).read_text(encoding="utf-8")
        result = await all_roles({"payload": raw})
        first = await calculate({"payload": raw})
        assert first["status"] == "handoff_ready", first
        split = await render({"journeyJson": first["journeyJson"]})
        assert result == split and result["status"] == "needs_verification", result
        assert result["itineraryText"].startswith("【演示数据，不用于实际出行】") and result["exportDataJson"] == ""
        plan = json.loads(result["journeyJson"])
        if "合成交通" in name:
            assert plan["stageStatus"]["traffic"] == "has_verified_windows", plan["stageStatus"]
            assert plan["transportPlanJson"]["options"][0]["schoolArrivalWithBufferAt"] == "2026-11-15T17:20"
        else:
            assert plan["stageStatus"]["traffic"] == "needs_verification" and not plan["transportPlanJson"]["options"]

    joint = HERE / "试运行_03实际交接至08_粘贴问答.json"
    if joint.is_file():
        raw = joint.read_text(encoding="utf-8")
        assert "spotSelectionJson" not in json.loads(raw)
        spots = script(HERE.parent / "03_景点筛选任务流/快速验收_单节点.py")
        selected = await spots({"handoffJson": raw})
        assert selected["status"] == "ready", selected
        result = await all_roles({"payload": raw, "spotSelectionJson": selected["spotSelectionJson"]})
        actual = json.loads(result["journeyJson"])
        assert actual["spotSelectionJson"] == json.loads(selected["spotSelectionJson"])
        assert actual["stageStatus"]["traffic"] == "has_verified_windows", result
        assert actual["stageStatus"]["review"] == "needs_verification" and result["status"] == "needs_verification"
        overwrite_attempt = dict(json.loads(raw), spotSelectionJson={"selectedDestination": "不同城市"})
        result2 = await all_roles({"payload": overwrite_attempt, "spotSelectionJson": selected["spotSelectionJson"]})
        assert result2 == result
    end_to_end = HERE / "试运行_八角色联动_粘贴问答.json"
    if end_to_end.is_file():
        raw = end_to_end.read_text(encoding="utf-8")
        source = json.loads(raw)
        assert "selectionJson" not in source and "spotSelectionJson" not in source and "selectedDestination" not in source
        select = script(HERE.parent / "平台总控联动任务流/01_需求到选城_代码节点.py")
        spots = script(HERE.parent / "03_景点筛选任务流/快速验收_单节点.py")
        city = await select({"handoffJson": raw})
        assert json.loads(city["selectionJson"])["selectedDestination"] == "包头", city
        selected = await spots({"handoffJson": city["contextJson"]})
        assert selected["status"] == "ready", selected
        result = await all_roles({"payload": raw, "spotSelectionJson": selected["spotSelectionJson"]})
        journey = json.loads(result["journeyJson"])
        assert journey["spotSelectionJson"] == json.loads(selected["spotSelectionJson"])
        assert journey["stageStatus"]["traffic"] == "has_verified_windows", journey["stageStatus"]
        assert journey["stageStatus"]["budget"] == "pending_quotes" and "合成团餐报价" in result["itineraryText"], result["itineraryText"]
        assert result["status"] == "needs_verification" and result["exportDataJson"] == ""
        print("八角色：真实需求/选城代码→真实景点代码→交通至呈现；未预填交接。")
    assert (await all_roles({"payload": "bad json"}))["status"] == "missing_input"
    assert (await all_roles({"payload": {"spotSelectionJson": {"selectedDestination": "包头"}}}))["status"] == "missing_selection"
    print("联动后备：单节点／拆分结果一致，03 实际输出传到 04→08，未知与演示标识正确。")


if __name__ == "__main__":
    asyncio.run(check())
