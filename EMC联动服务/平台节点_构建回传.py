import json


async def main(args: Args) -> Output:
    p = args.params
    packet = json.loads(p["packetJson"])
    if packet.get("done") is True or not packet.get("taskId"):
        raise ValueError("当前没有待执行角色，禁止重复回传")
    raw = p.get("finalContent")
    result = json.dumps(raw, ensure_ascii=False) if isinstance(raw, dict) else str(raw or "").strip()
    # 空结果交给总控有界重试；不把它当作成功结果写入。
    body = {
        "op": "complete",
        "tenantId": str(p.get("INNER_unitId") or ""),
        "actorId": str(p.get("INNER_userId") or ""),
        "conversationId": str(p.get("INNER_conversationId") or ""),
        "scopeToken": packet["scopeToken"],
        "taskId": packet["taskId"],
        "modelOutput": result,
    }
    return {"payload": json.dumps(body, ensure_ascii=False)}
