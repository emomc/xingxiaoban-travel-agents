import json


async def main(args: Args) -> Output:
    raw = args.params.get("packets")
    if isinstance(raw, list):
        raw = next((item for item in reversed(raw) if item), None)
    try:
        value = json.loads(raw) if isinstance(raw, str) else raw
    except (ValueError, TypeError):
        value = None
    if not isinstance(value, dict) or value.get("ok") is not True:
        return {"replyText": "联动服务这轮未返回有效结果，请重试。"}
    if value.get("done") is not True:
        return {"replyText": "本轮尚有角色待处理，请继续本次规划。"}
    reply = str(value.get("replyText") or "请补充本次研学条件。")
    links = [url for url in value.get("links", [])
             if isinstance(url, str) and url.startswith(("https://", "http://")) and url not in reply]
    if links and value.get("status") != "closed":
        reply += "\n\n资源查询原始跳转链接（价格与余量以打开后为准）：\n"
        reply += "\n".join("资源" + str(i + 1) + "：" + url
                           for i, url in enumerate(links[:8]))
    return {"replyText": reply}
