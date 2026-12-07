import hashlib
import ipaddress
import json
import re
from datetime import date
from urllib.parse import urlsplit, urlunsplit


PERIODS = {"AM": "上午", "PM": "下午", "EVENING": "晚上"}
URL_RE = re.compile(r'https?://[^\s<>"\u3000\]\[()，。；]+', re.I)
SLOT_RE = re.compile(r"D\d{2}-(?:AM|PM|EVENING)")


def param(args, key):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and isinstance(params.get("params"), dict):
        params = params["params"]
    return params.get(key) if isinstance(params, dict) else getattr(params, key, None)


def dump(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def decoded(data):
    for _ in range(4):
        if not isinstance(data, str):
            break
        raw = data.strip().lstrip("\ufeff")
        match = re.fullmatch(r"\x60{3}(?:json)?\s*(.*?)\s*\x60{3}", raw, flags=re.I | re.S)
        try:
            data = json.loads(match[1] if match else raw)
        except (ValueError, TypeError):
            break
    return data


def obj(raw, marker=None):
    data = decoded(raw)
    for _ in range(4):
        if not isinstance(data, dict) or marker is None or marker in data:
            break
        nested = next((data.get(key) for key in ("output", "finalContent", "data", "result") if data.get(key)), None)
        if nested is None:
            break
        data = decoded(nested)
    return data if isinstance(data, dict) else {}


def text(value, length=140):
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value).strip()[:length]


def city_key(value):
    return re.sub(r"(?:市|地区|自治州)$", "", text(value, 50)).casefold()


def candidate_slots(targets):
    for day in targets.get("days") or []:
        if not isinstance(day, dict) or type(day.get("dayIndex")) is not int:
            continue
        for slot in day.get("slots") or []:
            if (isinstance(slot, dict) and slot.get("includeInRecommendation") is True
                    and type(slot.get("requestedCount")) is int and slot["requestedCount"] > 0
                    and SLOT_RE.fullmatch(text(slot.get("slotId"), 24))):
                yield day, slot


def query(args):
    targets = obj(param(args, "slotTargetsJson"), "days")
    demand = obj(param(args, "demandJson"), "selectedDestination")
    city = text(demand.get("selectedDestination") or targets.get("selectedDestination"), 30)
    slots = list(candidate_slots(targets))
    if not city or not slots or targets.get("status") != "ready":
        return {"queryText": "", "kbQuery": "", "queryStatus": "no_search"}
    # 检索只需要城市和场馆类别，不传学校、人名、出行日期、预算或完整对话。
    tags = (
        ("文化历史", ("历史", "文化", "文物", "非遗", "博物馆")),
        ("科技实践", ("科技", "动手", "实践", "创新", "实验")),
        ("自然生态", ("自然", "生态", "地质", "环境", "动物", "植物", "海洋")),
        ("工业教育", ("工业", "生产", "工厂", "制造")),
        ("劳动教育", ("劳动", "农耕", "农业", "手工")),
        ("红色教育", ("红色", "革命", "党史")),
    )
    terms = [text(demand.get("studyDirection"))] + [text(slot.get("themePreference")) for _, slot in slots]
    themes = [name for name, words in tags if any(word in term for term in terms for word in words)]
    theme = " ".join(themes[:3]) or "研学实践"
    areas = []
    for _, slot in slots:
        area = text(slot.get("areaPreference"), 20)
        if (re.fullmatch(r"[\u4e00-\u9fff]{2,12}(?:区|县|镇)", area)
                and area not in areas):
            areas.append(area)
    regional = " ".join(areas[:3])
    return {
        "queryText": " ".join(filter(None, (city, regional, theme, "博物馆 科技馆 研学场馆 官网 团体预约 参观开放"))),
        "kbQuery": " ".join(filter(None, (city, regional, theme, "场馆 团体开放 预约"))),
        "queryStatus": "ready",
    }


def clean_url(raw):
    try:
        parts = urlsplit(text(raw, 1600).rstrip(".,;，。；"))
        host = (parts.hostname or "").rstrip(".").lower()
        if (parts.scheme.lower() not in ("https", "http") or "." not in host
                or parts.username or parts.password or parts.port not in (None, 80, 443)
                or host.endswith((".local", ".internal", ".localhost", ".lan"))):
            return ""
        try:
            if not ipaddress.ip_address(host).is_global:
                return ""
        except ValueError:
            # 阻止整数、八进制和十六进制形式的替代 IP 表示。
            if re.fullmatch(r"[0-9a-fx.]+", host) or not re.fullmatch(r"[a-z0-9.-]+", host):
                return ""
        return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path or "/", parts.query, ""))
    except ValueError:
        return ""


def official_host(url):
    host = urlsplit(url).hostname or ""
    return host.endswith((".gov.cn", ".edu.cn")) or host in ("gov.cn", "edu.cn")


def date_closures(value, refs, name):
    if not isinstance(value, list):
        return []
    rows = {}
    for row in value[:12]:
        if not isinstance(row, dict):
            continue
        stamp, quote = text(row.get("date"), 12), text(row.get("quote"), 200)
        try:
            day = date.fromisoformat(stamp)
        except ValueError:
            continue
        if (day.isoformat() != stamp or name not in quote
                or not re.search(r"全天(?:闭馆|暂停开放|不对外开放)|闭馆(?:一天|一日)|当日闭馆", quote)):
            continue
        if re.search(r"如遇|预计|拟|可能|部分|恢复开放|闭馆时间|闭馆前|上午|下午|晚间|\d{1,2}[:：]\d{2}", quote):
            continue
        local_date = re.compile(rf"{day.year}年\s*0?{day.month}月\s*0?{day.day}[日号]")
        if stamp not in quote and not local_date.search(quote):
            continue
        source = next((ref for ref in refs if ref["officialHost"] and ref["sourceKind"] == "page"
                       and quote in ref["excerpt"]), None)
        if source:
            rows[stamp] = {"date": stamp, "sourceUrl": source["url"], "quote": quote}
    return list(rows.values())


def evidence(args):
    sources = {}
    remaining = 300

    def push(raw_url, title="", excerpt="", kind="search"):
        url = clean_url(raw_url)
        if not url or len(sources) >= 24 and url not in sources:
            return
        key = "E" + hashlib.sha256(url.encode()).hexdigest()[:10].upper()
        row = sources.setdefault(url, {
            "evidenceId": key, "url": url, "title": "", "excerpt": "",
            "sourceKind": kind, "officialHost": official_host(url),
        })
        if text(title, 130):
            row["title"] = text(title, 130)
        excerpt = text(excerpt, 2000)
        priority = {"search": 0, "knowledge": 1, "page": 2}
        if excerpt and (priority[kind] > priority[row["sourceKind"]]
                        or priority[kind] == priority[row["sourceKind"]] and len(excerpt) > len(row["excerpt"])):
            row["excerpt"] = excerpt
            row["sourceKind"] = kind

    def walk(raw, kind, depth=0):
        nonlocal remaining
        if remaining <= 0 or depth > 9:
            return
        remaining -= 1
        raw = decoded(raw)
        if isinstance(raw, dict):
            url = next((raw[k] for k in ("url", "link", "href", "source_url", "sourceUrl") if isinstance(raw.get(k), str)), "")
            title = next((raw[k] for k in ("title", "name") if isinstance(raw.get(k), str)), "")
            excerpt = next((raw[k] for k in ("excerpt", "snippet", "summary", "content", "description", "text") if isinstance(raw.get(k), str)), "")
            if url:
                push(url, title, excerpt, kind)
            for key, value in raw.items():
                if key not in {"url", "link", "href", "source_url", "sourceUrl", "title", "name"} and (not url or value is not excerpt):
                    walk(value, kind, depth + 1)
        elif isinstance(raw, list):
            for value in raw[:50]:
                walk(value, kind, depth + 1)
        elif isinstance(raw, str):
            # 兼容 Markdown、纯文本链接。没有可信可引用片段时仅记录链接。
            for match in URL_RE.finditer(raw[:20000]):
                push(match[0], kind=kind)

    walk(param(args, "searchRaw"), "search")
    walk(param(args, "pageRaw"), "page")
    walk(param(args, "kbRaw"), "knowledge")
    rows = list(sources.values())
    official = [row["url"] for row in rows if row["officialHost"]][:6]
    return {
        "evidenceJson": dump({"sources": rows}),
        "officialUrlsText": "\n".join(official),
        "sourceStatus": "official" if official else ("references" if rows else "empty"),
    }


def catalog(args):
    demand = obj(param(args, "demandJson"), "selectedDestination")
    targets = obj(param(args, "slotTargetsJson"), "days")
    if targets.get("status") != "ready":
        return {"catalogJson": dump({"spots": [], "slotOptions": {}}),
                "cardText": "请先确认分时段景点数量。", "slotSpotOptions": [], "modeOptions": [],
                "catalogStatus": "invalid_input"}
    city = text(demand.get("selectedDestination") or targets.get("selectedDestination"), 30)
    raw = obj(param(args, "catalogRaw"), "spots")
    sources = obj(param(args, "evidenceJson"), "sources").get("sources") or []
    sources_by_id = {row["evidenceId"]: row for row in sources
                     if isinstance(row, dict) and row.get("evidenceId") and clean_url(row.get("url"))}
    all_spots = {}
    raw_spots = raw.get("spots")
    if not isinstance(raw_spots, list):
        raw_spots = []
    for item in raw_spots[:40]:
        if not isinstance(item, dict):
            continue
        name = text(item.get("name"), 60)
        area = text(item.get("area"), 30)
        address = text(item.get("address"), 100)
        ids = item.get("sourceIds")
        if not isinstance(ids, list):
            continue
        refs = [sources_by_id[key] for key in dict.fromkeys(x for x in ids if isinstance(x, str))
                if key in sources_by_id][:3]
        # 名称必须实际出现在关联资料标题/片段；只返回链接本身不能支持场馆推断。
        refs = [row for row in refs if name and name in (text(row.get("title"), 130) + text(row.get("excerpt"), 2000))]
        if not refs or not city or city_key(item.get("city")) != city_key(city):
            continue
        reference_text = "\n".join(text(row.get("title"), 130) + text(row.get("excerpt"), 2000) for row in refs)
        if city_key(city) not in reference_text.casefold():
            continue
        address = address if address and address in reference_text else ""
        area = area if area and area in reference_text else ""
        note = text(item.get("visitNote"), 130)
        note = note if note and note in reference_text else ""
        key = "\x1f".join((city_key(city), name.casefold(), address.casefold() or area.casefold()))
        spot_id = "S" + hashlib.sha256(key.encode()).hexdigest()[:10].upper()
        minutes = item.get("suggestedMinutes")
        all_spots[spot_id] = {
            "spotId": spot_id, "name": name, "city": city, "area": area or None, "address": address or None,
            "activity": text(item.get("activity"), 95) or None,
            "suggestedMinutes": minutes if type(minutes) is int and 5 <= minutes <= 360 else None,
            "visitNote": note or None,
            "sourceUrls": [row["url"] for row in refs],
            "closedDates": date_closures(item.get("closedDates"), refs, name),
            "evidenceStatus": "official_reference" if any(row.get("officialHost") for row in refs) else "reference",
        }
    # 这里按偏好组织备选；不凭开放摘要断言预约成功或计划当日开放。
    mode_options = [{"text": "自己填写"}]
    slot_options, options, cards = {}, [], []
    if all_spots:
        for day, slot in candidate_slots(targets):
            key = slot["slotId"]
            area = text(slot.get("areaPreference"))
            theme = text(slot.get("themePreference"))

            def rank(item):
                desc = " ".join(filter(None, (item["name"], item["area"], item["activity"])))
                return (-int(bool(area and area in desc)), -int(bool(theme and theme in desc)),
                        item["evidenceStatus"] != "official_reference", item["name"])

            local_date = day.get("localDate")
            available_spots = [item for item in all_spots.values()
                               if not any(row["date"] == local_date for row in item["closedDates"])]
            choices = sorted(available_spots, key=rank)[:min(4, max(2, slot["requestedCount"] + 1))]
            label = f"第 {day['dayIndex']} 天{PERIODS.get(slot.get('period'), '')}"
            slot_options[key] = [item["spotId"] for item in choices]
            cards.append(label + "：希望选 " + str(slot["requestedCount"]) + " 个；"
                         + ("、".join(item["name"] for item in choices) or "暂无可列出的候选"))
            for item in choices:
                if len(options) < 36:
                    options.append({"text": f"[{key}|{item['spotId']}] {label}｜{item['name']}"})
        if options:
            mode_options = [{"text": "自己多选"}, {"text": "按目标帮我选"}, *mode_options]
    used = {spot_id for ids in slot_options.values() for spot_id in ids}
    kept = [item for spot_id, item in all_spots.items() if spot_id in used]
    if kept:
        cards.append("")
        for item in kept:
            details = [item["area"], item["address"], ("研学建议：" + item["activity"]) if item["activity"] else None, item["visitNote"]]
            if item["suggestedMinutes"]:
                details.append(f"建议停留 {item['suggestedMinutes']} 分钟")
            cards.append(item["name"] + "｜" + "；".join(filter(None, details)) + "｜预约与开放待核实")
            cards.append("来源：" + "；".join(item["sourceUrls"]))
        if sum(map(len, slot_options.values())) > len(options):
            cards.append("按钮最多显示前 36 项；未显示的景点可选「自己填写」。")
    else:
        cards.append("暂未找到足以核对的景点资料。你可以填写想去的场馆和时段，我会标为待核实。")
    return {
        "catalogJson": dump({"selectedDestination": city, "spots": list(all_spots.values()), "slotOptions": slot_options}),
        "cardText": "\n".join(cards), "slotSpotOptions": options, "modeOptions": mode_options,
        "catalogStatus": "ready" if options else "manual_only",
    }


async def main(args: Args) -> Output:
    action = param(args, "action")
    if action == "query":
        return query(args)
    if action == "evidence":
        return evidence(args)
    if action == "catalog":
        return catalog(args)
    raise ValueError("检索与候选：请把 action 配为 query、evidence 或 catalog。")
