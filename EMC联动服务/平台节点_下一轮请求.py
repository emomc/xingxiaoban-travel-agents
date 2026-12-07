import json
import re
import uuid


async def main(args: Args) -> Output:
    p = args.params
    raw = p.get("packetJson")
    packet = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(packet, dict) or not packet.get("tripId"):
        raise ValueError("缺少当前行程编号，请绑定八角色协作的packetJson")
    option_answer = str(p.get("optionAnswer") or "").strip()
    if p.get("interactionMode") == "multi_choice":
        selected = p.get("spotAnswer") or ""
        if isinstance(selected, str):
            try:
                decoded = json.loads(selected)
                if isinstance(decoded, list):
                    selected = decoded
            except (ValueError, TypeError):
                pass
        if isinstance(selected, list):
            labels = list(dict.fromkeys(str(x).strip() for x in selected if isinstance(x, str) and x.strip()))
            commands = {"自己填写", "按目标帮我选", "后面都帮我选", "景点换一批", "确认本时段"}
            user_message = "__EMC_MULTI_CONFLICT__" if len(labels) > 1 and commands.intersection(labels) else "、".join(labels)
        else:
            user_message = str(selected).strip()
            commands = {"自己填写", "按目标帮我选", "后面都帮我选", "景点换一批", "确认本时段"}
            labels = [x.strip() for x in re.split(r"[、,，;；\n]+", user_message) if x.strip()]
            if len(labels) > 1 and commands.intersection(labels):
                user_message = "__EMC_MULTI_CONFLICT__"
    elif p.get("interactionMode") == "choice":
        # Only this turn's active interaction can provide an answer. Outputs
        # from skipped branches may still contain the preceding turn's value.
        user_message = (
            str(p.get("USER_INTERRUPTER_INPUT") or "").strip()
            if option_answer in ("自己填写", "自己修改")
            else option_answer
        )
    else:
        user_message = str(p.get("USER_INTERRUPTER_INPUT") or "").strip()
    body = {
        "op": "begin" if user_message else "keep_alive",
        "dialogueMode": "model_first",
        "nativeExportEnabled": True,
        "entryMode": "continue",
        "tripId": str(packet["tripId"]),
        "tenantId": str(p.get("INNER_unitId") or ""),
        "actorId": str(p.get("INNER_userId") or ""),
        "conversationId": str(p.get("INNER_conversationId") or ""),
        "userMessage": user_message,
        "requestId": str(uuid.uuid4()),
    }
    if not all(body[k] for k in ("tenantId", "actorId", "conversationId")):
        raise ValueError("平台会话身份为空，请检查绑定")
    return {"payload": json.dumps(body, ensure_ascii=False)}
