import json
import uuid


async def main(args: Args) -> Output:
    p = args.params
    body = {
        "op": "begin",
        "dialogueMode": "model_first",
        "nativeExportEnabled": True,
        "entryMode": "start",
        "tenantId": str(p.get("INNER_unitId") or ""),
        "actorId": str(p.get("INNER_userId") or ""),
        "conversationId": str(p.get("INNER_conversationId") or ""),
        "userMessage": str(p.get("INNER_trigger_ques") or ""),
        "requestId": str(uuid.uuid4()),
    }
    if not all(body[k] for k in ("tenantId", "actorId", "conversationId", "userMessage")):
        raise ValueError("平台身份或原始消息为空，请检查系统变量绑定")
    return {"payload": json.dumps(body, ensure_ascii=False)}
