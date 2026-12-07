import json
import re
from datetime import date, datetime, time, timedelta
from urllib.parse import urlsplit


DAY_NAMES = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}
PERIODS = {"AM": 0, "PM": 1, "EVENING": 2}
LABELS = {"fits": "按当前证据可在截止前返校", "too_late": "按当前证据会晚于返校截止", "unknown": "返校待核实"}


def param(args, name):
    value = getattr(args, "params", args)
    if isinstance(value, dict) and isinstance(value.get("params"), dict):
        value = value["params"]
    return value.get(name) if isinstance(value, dict) else getattr(value, name, None)


def obj(raw, *keys, stop_at=()):
    for _ in range(5):
        if isinstance(raw, str):
            s = raw.strip().lstrip("\ufeff")
            block = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", s, re.I | re.S)
            payload = block[1] if block else s
            try:
                raw = json.loads(payload)
            except (TypeError, ValueError):
                # 超星问答会将粘贴的 JSON 分隔引号改成中文弯引号。
                if "“" not in payload and "”" not in payload:
                    return {}
                try:
                    raw = json.loads(payload.replace("“", '"').replace("”", '"'))
                except (TypeError, ValueError):
                    return {}
        elif isinstance(raw, dict):
            if any(key in raw for key in stop_at):
                return raw
            wrapped = next((k for k in keys if k in raw), None)
            if wrapped is None:
                return raw
            raw = raw[wrapped]
        else:
            return {}
    return {}


def items(value):
    return value if isinstance(value, list) else []


def clean(value, limit=150):
    return re.sub(r"\s+", " ", value).strip()[:limit] if isinstance(value, str) else ""


def city_key(value):
    return clean(value).removesuffix("市").casefold()


def number(value, maximum):
    s = str(value).strip() if type(value) in (str, int) else ""
    if re.fullmatch(r"[0-9]{1,6}", s) and int(s) <= maximum:
        return int(s)
    return None


def day(value):
    s = clean(value)
    if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", s):
        try:
            result = date.fromisoformat(s)
            return result if 1900 <= result.year <= 9900 else None
        except ValueError:
            pass
    return None


def moment(value):
    s = clean(value, 80)
    m = re.fullmatch(r"([0-9]{4}-[0-9]{2}-[0-9]{2})[T ]([01][0-9]|2[0-3]):([0-5][0-9])", s)
    d = day(m[1]) if m else None
    return datetime.combine(d, time(int(m[2]), int(m[3]))) if d else None


def stamp(value):
    return value.isoformat(timespec="minutes") if value else None


def inclusion(value):
    if type(value) is bool:
        return value
    s = clean(value).lower()
    if s in ("true", "包含", "包含往返", "含往返", "两天包含往返"):
        return True
    if s in ("false", "不包含", "不含往返", "不包含往返", "往返另计"):
        return False
    return None


def url(value):
    s = clean(value, 1800)
    try:
        u = urlsplit(s)
        if u.scheme in ("https", "http") and u.hostname and not u.username and not u.password and " " not in s:
            return s
    except ValueError:
        pass
    return None


def return_deadline(conditions, final_day):
    explicit = conditions.get("returnDeadline")
    if clean(explicit):
        return moment(explicit)
    raw = clean(conditions.get("returnBy"))
    if moment(raw):
        return moment(raw)
    matches = list(re.finditer(r"(?<![0-9])([01]?[0-9]|2[0-3])\s*(?:[:：]\s*([0-5][0-9])|点(?:\s*(半|[0-5]?[0-9])\s*分?)?|时(?:\s*([0-5]?[0-9])\s*分?)?)(?![0-9])", raw))
    if len(matches) != 1 or re.search(r"左右|以后|之后|大约|预计|上午|晚上|凌晨|傍晚|中午|下午", raw):
        return None
    m = matches[0]
    if not re.search(r"之前|前|最晚|不晚于|截止|以前", raw):
        return None
    minute_text = m[2] or m[3] or m[4] or "0"
    minutes = 30 if minute_text == "半" else int(minute_text)
    exact = re.search(r"(?<![0-9])([0-9]{4}-[0-9]{2}-[0-9]{2})(?![0-9])", raw)
    # 若文字中还有独立日期但不符合 YYYY-MM-DD，避免将其套用到末日。
    if not exact and re.search(r"[0-9]\s*(?:年|月|号|日)|[0-9]\s*[/.-]\s*[0-9]", raw):
        return None
    deadline_day = day(exact[1]) if exact else final_day
    if deadline_day is None:
        return None
    weekday = re.search(r"(?:周|星期)([一二三四五六日天])", raw)
    if weekday and deadline_day.weekday() != DAY_NAMES[weekday[1]]:
        return None
    return datetime.combine(deadline_day, time(int(m[1]), minutes))


def leg(value, from_city, to_city, expected_day):
    if not isinstance(value, dict) or not expected_day:
        return None, None
    depart, arrive = moment(value.get("departAt")), moment(value.get("arriveAt"))
    a, b = clean(value.get("fromName")), clean(value.get("toName"))
    source = url(value.get("sourceUrl"))
    if not (depart and arrive and depart < arrive and depart.date() == expected_day and source and a and b):
        return None, None
    if city_key(value.get("fromCity")) != city_key(from_city) or city_key(value.get("toCity")) != city_key(to_city):
        return None, None
    return {
        "fromName": a, "toName": b, "departAt": stamp(depart), "arriveAt": stamp(arrive),
        "serviceLabel": clean(value.get("serviceLabel"), 60) or None, "sourceUrl": source,
    }, (depart, arrive)


def transfer(value, from_name, to_name):
    if not isinstance(value, dict) or not from_name or not to_name:
        return None
    minutes, source = number(value.get("minutes"), 720), url(value.get("sourceUrl"))
    if minutes is None or not source or clean(value.get("fromName")) != from_name or clean(value.get("toName")) != to_name:
        return None
    if minutes == 0 and from_name != to_name:
        return None
    return {"fromName": from_name, "toName": to_name, "minutes": minutes, "sourceUrl": source}


def margin(raw, maximum=180):
    if not isinstance(raw, dict):
        return None
    value = number(raw.get("minutes"), maximum)
    source = url(raw.get("sourceUrl"))
    basis = clean(raw.get("basis"), 120)
    if value is None or (not source and (raw.get("providedByOrganizer") is not True or not basis)):
        return None
    return {"minutes": value, "sourceUrl": source, "basis": basis or None}


def anchors(spot, days):
    groups = {}
    for selected in items(spot.get("selectedSpots")):
        if not isinstance(selected, dict):
            continue
        m = re.fullmatch(r"D([0-9]+)-(AM|PM|EVENING)", clean(selected.get("slotId"), 25))
        name = clean(selected.get("name"))
        if m and name:
            groups.setdefault((int(m[1]), PERIODS[m[2]]), []).append(name)
    if not groups:
        return [], []
    first_day_keys = sorted(k for k in groups if k[0] == 1)
    last_day_keys = sorted(k for k in groups if k[0] == days)
    return (groups[first_day_keys[0]] if first_day_keys else [], groups[last_day_keys[-1]] if last_day_keys else [])


def evaluate(raw, index, origin, destination, outbound_day, inbound_day, first_names, last_names, school, deadline):
    mode = clean(raw.get("mode"), 40)
    if not mode:
        return None
    # 导航链接单列。即使同一 URL 被误放入来源字段，也不能拿来算时长。
    navigation = list(dict.fromkeys(u for x in items(raw.get("navigationUrls")) if (u := url(x))))[:6]

    def proof(name):
        data = raw.get(name)
        if isinstance(data, dict) and url(data.get("sourceUrl")) in navigation:
            return None
        return data

    out, out_times = leg(proof("outbound"), origin, destination, outbound_day)
    back, back_times = leg(proof("inbound"), destination, origin, inbound_day)
    first_name = clean(raw.get("firstActivityName"))
    last_name = clean(raw.get("lastActivityName"))
    after_out = transfer(proof("arrivalToFirstActivity"), out["toName"], first_name) if out and first_name in first_names else None
    before_back = transfer(proof("lastActivityToDeparture"), last_name, back["fromName"]) if back and last_name in last_names else None
    after_back = transfer(proof("arrivalToSchool"), back["toName"], school) if back else None
    before_margin = margin(proof("boardingBuffer"))
    after_margin = margin(proof("schoolBuffer"))
    first = out_times[1] + timedelta(minutes=after_out["minutes"]) if after_out else None
    last = back_times[0] - timedelta(minutes=before_back["minutes"] + before_margin["minutes"]) if before_back and before_margin else None
    arrival = back_times[1] + timedelta(minutes=after_back["minutes"]) if after_back else None
    latest_school = arrival + timedelta(minutes=after_margin["minutes"]) if arrival and after_margin else None
    if first and first.date() != outbound_day:
        first = None
    if last and last.date() != inbound_day:
        last = None
    problems = []
    for condition, label in ((not out, "去程起终点、完整日期、班次及来源"),
                             (not back, "返程起终点、完整日期、班次及来源"),
                             (out and not first, "到达站至首个场馆的接驳"),
                             (back and not last, "末个场馆至返程站接驳和提前到站缓冲"),
                             (back and not after_back, "到站至学校接驳"),
                             (back and not after_margin, "返校预留缓冲")):
        if condition:
            problems.append(label)
    # “18 点前”保守地按严格早于处理。只算到站即可明确已经超时，早于时仍需校门接驳和缓冲。
    known_arrival = latest_school or arrival or (back_times[1] if back_times else None)
    fits = "unknown"
    if known_arrival and deadline and known_arrival >= deadline:
        fits = "too_late"
    elif latest_school and deadline and latest_school < deadline:
        fits = "fits"
    if first and last and last < first:
        problems.append("首日最早到场晚于最晚离场，不能安排活动")
        first = last = None
    sources = list(dict.fromkeys(x["sourceUrl"] for x in (out, back, after_out, before_back, after_back, before_margin, after_margin) if x and x.get("sourceUrl")))
    quoted = proof("transportQuote")
    quote = None
    if isinstance(quoted, dict):
        amount = quoted.get("amount")
        basis = quoted.get("basis")
        if type(amount) in (int, float) and 0 <= amount <= 1000000 and basis in ("per_person", "group_total") and url(quoted.get("sourceUrl")) and clean(quoted.get("scope")):
            quote = {"amount": amount, "basis": basis, "scope": clean(quoted["scope"]), "sourceUrl": url(quoted["sourceUrl"])}
            sources = list(dict.fromkeys(sources + [quote["sourceUrl"]]))
    return {
        "optionId": "T" + str(index), "mode": mode, "outbound": out, "inbound": back,
        "firstActivityName": first_name if first else None, "lastActivityName": last_name if last else None,
        "firstActivityNotBefore": stamp(first), "lastActivityEndBy": stamp(last),
        "schoolArrivalAt": stamp(arrival), "schoolArrivalWithBufferAt": stamp(latest_school),
        "returnFeasibility": fits, "pendingChecks": problems + ["团体余量、票价有效性及订票条件"],
        "sourceUrls": sources, "navigationUrls": navigation, "transportQuote": quote,
    }


async def main(args: Args) -> Output:
    raw_spot = param(args, "spotSelectionJson")
    wrapped = obj(raw_spot, "finalContent", "output", stop_at=("spotSelectionJson",))
    envelope = wrapped if "spotSelectionJson" in wrapped else {}
    spot = obj(envelope.get("spotSelectionJson", raw_spot), "spotSelectionJson", "finalContent", "output")

    def input_value(name):
        explicit = param(args, name)
        if explicit is not None and (not isinstance(explicit, str) or explicit.strip()):
            return explicit
        return envelope.get(name, explicit)

    evidence = obj(input_value("transportEvidenceJson"), "transportEvidenceJson", "finalContent", "output", "data")
    conditions = dict(spot.get("conditions")) if isinstance(spot.get("conditions"), dict) else {}
    origin = clean(conditions.get("departCity") or spot.get("departCity"))
    destination = clean(spot.get("selectedDestination") or conditions.get("destination"))
    school = clean(conditions.get("schoolAddress") or conditions.get("schoolName") or input_value("schoolNameOrAddress"))
    days = number(conditions.get("tripDays"), 60)
    included = inclusion(conditions.get("travelTimeIncluded"))
    exact = day(conditions.get("travelDateExact")) or day(conditions.get("travelDate"))
    outbound = day(conditions.get("outboundDate")) or day(input_value("outboundDate"))
    inbound = day(conditions.get("inboundDate")) or day(input_value("inboundDate"))
    if included is True and exact and days:
        outbound = outbound or exact
        inbound = inbound or (exact + timedelta(days=days - 1))
    if outbound and inbound and inbound < outbound:
        outbound = inbound = None
    if not clean(conditions.get("returnDeadline")) and clean(input_value("returnDeadline")):
        conditions["returnDeadline"] = clean(input_value("returnDeadline"))
    deadline = return_deadline(conditions, inbound)
    first_names, last_names = anchors(spot, days)
    # 往返另计时，日期可能在活动日之外；单独的班次不直接成为活动时间边界。
    if included is not True:
        first_names, last_names = [], []
    city_known = bool(origin and destination)
    same_city = city_known and city_key(origin) == city_key(destination)
    options = []
    if city_known and not same_city:
        for i, entry in enumerate(items(evidence.get("options"))[:6], 1):
            option = evaluate(entry, i, origin, destination, outbound, inbound, first_names, last_names, school, deadline) if isinstance(entry, dict) else None
            if option:
                options.append(option)
    for option in options:
        option["usableForRouting"] = bool(option["returnFeasibility"] == "fits" and option["firstActivityNotBefore"] and option["lastActivityEndBy"] and spot.get("selectionConfirmed") is True)
    pending = []
    if not city_known:
        pending.append("补齐出发城市及已选目的地")
    if spot.get("selectionConfirmed") is not True:
        pending.append("确认每日场馆及首末活动地点")
    if included is None:
        pending.append("确认往返交通是否计入行程天数")
    if included is False:
        pending.append("往返另计；分别确认交通日与活动日，不把班次直接套到活动日")
    if not outbound or not inbound:
        pending.append("确认往返具体日期（年月日），周末等相对日期不能核对班次")
    if not school:
        pending.append("补齐校名或校门地址，以核算到站后的接驳")
    if not deadline:
        pending.append("确认最晚返校的年月日与时间")
    if same_city:
        pending.append("同城无需城际班次；核对校门到场馆及场馆回校的实际用车和耗时")
    elif not any(o["outbound"] and o["inbound"] for o in options):
        pending.append("核对当日双向班次或包车时刻、相关接驳及来源")
    if any(o["returnFeasibility"] == "too_late" for o in options):
        pending.append("淘汰已知返校超时的选项，或改用更早返程")
    if options:
        pending.append("核实团体余量和有效报价；交通费需与住宿、餐饮等合并核算总预算")
    usable = [o for o in options if o["usableForRouting"]]
    for option in options:
        pending.extend(option["pendingChecks"] if not option["usableForRouting"] else [])
    pending = list(dict.fromkeys(pending))
    status = "missing_input" if not city_known else "has_verified_windows" if usable else "needs_verification"
    plan = {
        "schemaVersion": "transport-plan-v1", "status": status, "origin": origin or None, "destination": destination or None,
        "conditions": conditions, "spotSelection": spot or None, "timeZone": "Asia/Shanghai", "schoolNameOrAddress": school or None,
        "outboundDate": outbound.isoformat() if outbound else None, "inboundDate": inbound.isoformat() if inbound else None,
        "returnDeadline": stamp(deadline), "options": options, "selectedOptionId": None, "pendingChecks": pending,
    }
    title = "交通方式比选" + (f" · {origin} → {destination}" if city_known else "")
    if same_city:
        lines = [title, "本次为同城活动，先核对学校与场馆之间的接驳。"]
    elif city_known:
        lines = [title]
        if not options:
            lines.append("可以先核对铁路和团体用车。当前没有足以核算的实际班次与接驳证据，先保留时间窗口。")
    else:
        lines = [title]
    for option in options:
        lines.append(f"\n{option['optionId']}｜{option['mode']}：{LABELS[option['returnFeasibility']]}")
        if option["usableForRouting"]:
            lines.append("首日最早到场：" + option["firstActivityNotBefore"].replace("T", " ") + "；末日最晚离场：" + option["lastActivityEndBy"].replace("T", " "))
            lines.append("按当前证据预计到校（含预留）：" + option["schoolArrivalWithBufferAt"].replace("T", " "))
        if option["sourceUrls"]:
            lines.append("证据链接：" + "；".join(option["sourceUrls"]))
        if option["navigationUrls"]:
            lines.append("导航入口：" + "；".join(option["navigationUrls"]))
    if pending:
        lines += ["\n下一步核对："] + ["• " + entry for entry in pending]
    return {"status": status, "transportPlanJson": json.dumps(plan, ensure_ascii=False, separators=(",", ":")), "transportText": "\n".join(lines)}
