"""超星代码节点：只归一化 EMC GET /api/meituan 回包；无联网、无事实推断。"""

import json
import re
from urllib.parse import urlsplit


SUCCESS = {"success", "ok", "completed"}
FAILURE = {"failed", "failure", "error", "timeout", "cancelled", "canceled"}
WRAPPERS = ("response", "data", "body", "result", "output", "finalContent")
MAX_RESPONSES = 24
MAX_JSON_CHARS = 2_000_000


def param(args, name):
    p = getattr(args, "params", args)
    if isinstance(p, dict):
        p = p.get("params", p)
    return p.get(name) if isinstance(p, dict) else getattr(p, name, None)


def supplied(value):
    return value is not None and (not isinstance(value, str) or bool(value.strip()))


def decode(value):
    for _ in range(6):
        if not isinstance(value, str):
            return value
        if len(value) > MAX_JSON_CHARS:
            raise ValueError("回包超出本节点支持的长度。")
        raw = value.strip().lstrip("\ufeff").strip()
        fence = re.fullmatch(r"```(?:json)?\s*([\s\S]*?)\s*```", raw, flags=re.I)
        try:
            value = json.loads(fence[1] if fence else raw)
        except (ValueError, TypeError, RecursionError):
            raise ValueError("回包不是合法 JSON；请绑定插件实际输出，不要只传摘要。") from None
    raise ValueError("回包的 JSON 包装层数过多。")


def valid_url(value):
    """Return the exact URL, without rebuilding/unquoting signed query parameters."""
    if not isinstance(value, str) or not value or value != value.strip():
        return None
    if re.search(r'[\x00-\x20\x7f<>"\\`]', value) or re.search(r"%(?![0-9A-Fa-f]{2})", value):
        return None
    try:
        parts = urlsplit(value)
        if parts.scheme.casefold() not in {"http", "https"} or not parts.netloc or not parts.hostname:
            return None
        if parts.username is not None or parts.password is not None:
            return None
        parts.port  # Validate malformed and out-of-range ports without changing the URL.
        host = parts.hostname.encode("idna").decode("ascii")
        if host.startswith(".") or ".." in host or not host.strip("."):
            return None
    except (ValueError, UnicodeError):
        return None
    return value


def source_label(value, default="EMC"):
    if not isinstance(value, str) or not value.strip():
        return default
    return re.sub(r"[\x00-\x1f\x7f]", " ", value).strip()[:80]


def response_shape(value):
    return isinstance(value, dict) and ("ok" in value or
        ("status" in value and any(k in value for k in ("markdown", "summary", "query", "links"))))


def collect(raw, source="EMC", depth=0):
    """Unwrap only documented internal envelopes; never mine arbitrary text for JSON."""
    if depth > 10:
        return [{"source": source, "error": "回包包装层数过多。"}]
    try:
        value = decode(raw)
    except ValueError as exc:
        return [{"source": source, "error": str(exc)}]
    if response_shape(value):
        return [{"source": source, "response": value}]
    if isinstance(value, list):
        if not value:
            return [{"source": source, "error": "回包数组为空。"}]
        items = []
        for entry in value:
            items.extend(collect(entry, source, depth + 1))
            if len(items) > MAX_RESPONSES:
                return items
        return items
    if isinstance(value, dict):
        label = source_label(value.get("source"), source)
        if "responses" in value:
            return collect(value["responses"], label, depth + 1)
        for key in WRAPPERS:
            if supplied(value.get(key)):
                return collect(value[key], label, depth + 1)
        content = value.get("content")
        if isinstance(content, list):
            blocks = [row["text"] for row in content if isinstance(row, dict) and row.get("type") == "text" and supplied(row.get("text"))]
            if blocks:
                return collect(blocks, label, depth + 1)
    return [{"source": source, "error": "没有找到 EMC 响应对象；需要含 ok、status 和原始正文的回包。"}]


def normalize(item, index):
    record = {"entryId": "EMC" + str(index), "source": item["source"], "sourceType": "EMC_raw_response",
              "evidenceStatus": "raw_pending_extraction", "state": "failed", "issues": [],
              "ok": None, "reportedStatus": None, "query": None, "city": None,
              "elapsed_ms": None, "cached": None, "summary": None, "markdown": None,
              "links": [], "linkType": "booking_redirect", "evidenceUrls": [], "discardedLinkCount": 0}
    raw = item.get("response")
    if not isinstance(raw, dict):
        record["issues"].append(item.get("error") or "无效响应。")
        return record
    record["ok"] = raw.get("ok") if type(raw.get("ok")) is bool else None
    record["reportedStatus"] = raw.get("status") if isinstance(raw.get("status"), str) else None
    for key in ("query", "city", "summary", "markdown"):
        if key in raw and isinstance(raw[key], str):
            record[key] = raw[key]  # Keep the exact body, including links and quoted dates.
        else:
            record["issues"].append(f"{key} 缺失或不是 String。")
    if type(raw.get("elapsed_ms")) is int and raw["elapsed_ms"] >= 0:
        record["elapsed_ms"] = raw["elapsed_ms"]
    elif "elapsed_ms" in raw:
        record["issues"].append("elapsed_ms 不是非负 Integer。")
    if type(raw.get("cached")) is bool:
        record["cached"] = raw["cached"]
    elif "cached" in raw:
        record["issues"].append("cached 不是 Boolean；缓存状态未确认。")
    links = raw.get("links")
    if isinstance(links, list):
        for value in links:
            valid = valid_url(value)
            if valid is None:
                record["discardedLinkCount"] += 1
            elif valid not in record["links"]:
                record["links"].append(valid)
    elif links is not None:
        record["issues"].append("links 不是 Array<String>，不使用该链接字段。")

    state = record["reportedStatus"].strip().casefold() if record["reportedStatus"] is not None else ""
    if record["ok"] is False:
        record["state"] = "failed"
        record["issues"].append("EMC 明确返回 ok=false。")
    elif record["ok"] is not True:
        record["state"] = "pending"
        record["issues"].append("ok 必须是 Boolean true 才能接受，当前未满足；需核对回包契约。")
    elif state in FAILURE:
        record["state"] = "failed"
        record["issues"].append("ok=true 但 status 明确失败，响应不一致，不使用其内容。")
    elif state not in SUCCESS:
        record["state"] = "pending"
        record["issues"].append("status 尚未列入已确认成功集合；保留原文等待核对，不当成功或伪装成 ok=false。")
    elif not any(isinstance(record[k], str) and record[k].strip() for k in ("markdown", "summary")):
        record["state"] = "pending"
        record["issues"].append("成功响应没有可供整理的正文或摘要。")
    else:
        record["state"] = "raw_ready"
    if record["discardedLinkCount"]:
        record["issues"].append(f"已移除 {record['discardedLinkCount']} 个非法或非 HTTP(S) 链接。")
    return record


def output(status, entries, note=""):
    counts = {key: sum(row["state"] == key for row in entries) for key in ("raw_ready", "failed", "pending")}
    buy_links = []
    for row in entries:
        if row["state"] == "raw_ready":
            for link in row["links"]:
                if link not in buy_links:
                    buy_links.append(link)
    labels = {"raw_ready": "原始回包已接收，待提取", "partial_failure": "部分请求失败",
              "partial_pending": "部分状态待核对", "failed": "请求失败", "pending": "响应状态待核对",
              "pending_with_failures": "部分请求失败，其余状态待核对", "missing_input": "未收到资源回包",
              "invalid_input": "资源回包超出本节点限制"}
    lines = [labels[status], f"接收 {counts['raw_ready']} 条原始资料；失败 {counts['failed']} 条；待核对 {counts['pending']} 条。"]
    if note:
        lines.append(note)
    for row in entries:
        title = {"raw_ready": "原文待整理", "failed": "失败", "pending": "待核对"}[row["state"]]
        lines.append(f"• {row['entryId']}（{row['source']}）：{title}。")
        if row["state"] != "raw_ready":
            lines.extend("  " + issue for issue in row["issues"])
    lines.append("这些是 EMC 原始资料，尚未核实为班次、价格、预约或团体名额；预订跳转链接单列，不作为事实证据链接。")
    document = {"schemaVersion": "emc-resource-raw-v1", "status": status, "sourceType": "EMC_raw_response",
                "evidenceStatus": "raw_pending_extraction", "counts": counts, "entries": entries,
                "linkType": "booking_redirect", "evidenceUrls": []}
    return {"status": status, "resourceEvidenceJson": json.dumps(document, ensure_ascii=False, allow_nan=False),
            "resourceText": "\n".join(lines), "buyLinks": buy_links}


async def main(args: Args) -> Output:
    inputs = [("emcResponses", "EMC"), ("railRaw", "铁路查询用途"),
              ("flightRaw", "航空查询用途"), ("localRaw", "目的地服务查询用途")]
    collected = []
    for name, label in inputs:
        raw = param(args, name)
        if supplied(raw):
            collected.extend(collect(raw, label))
            if len(collected) > MAX_RESPONSES:
                return output("invalid_input", [], "一次最多处理 24 条回包，请拆分批次；本次未使用任何内容。")
    if not collected:
        return output("missing_input", [])
    entries = [normalize(row, i) for i, row in enumerate(collected, 1)]
    states = {row["state"] for row in entries}
    if states == {"raw_ready"}:
        status = "raw_ready"
    elif states == {"failed"}:
        status = "failed"
    elif states == {"pending"}:
        status = "pending"
    elif "raw_ready" in states:
        status = "partial_failure" if "failed" in states else "partial_pending"
    else:
        status = "pending_with_failures"
    return output(status, entries)
