# 由生成可粘贴节点.py 从真实工作区节点生成。平台代码编辑器直接粘贴整份文件。


import json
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
        value = value.strip().lstrip("\ufeff").strip()
        fence = re.fullmatch(r"```(?:json)?\s*([\s\S]*?)\s*```", value, flags=re.I)
        value = fence[1] if fence else value
        try:
            value = json.loads(value)
        except (ValueError, TypeError, RecursionError):
            if "“" not in value and "”" not in value:
                return {}
            try:
                value = json.loads(value.replace("“", '"').replace("”", '"'))
            except (ValueError, TypeError, RecursionError):
                return {}
    return value if isinstance(value, dict) else {}


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def banner(data, message):
    return ("【演示数据，不用于实际出行】\n" if data.get("demoOnly") is True else "") + message



def _make_traffic():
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

    return main


def _make_route():
    import json
    import re
    from datetime import date, datetime


    PERIODS = {"MORNING": "上午", "AFTERNOON": "下午", "EVENING": "晚上"}
    PROTECTED = {"breakfast": "早餐", "lunch": "午餐", "dinner": "晚餐", "lunchRest": "午休",
                 "midday_rest": "午休", "lunch_rest": "午休", "rest": "休息", "sleep": "睡眠"}


    def get_param(args, name):
        params = getattr(args, "params", args)
        if isinstance(params, dict):
            params = params.get("params", params)
        return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


    def text(v):
        return v.strip() if isinstance(v, str) else ""


    def objects(v):
        return [x for x in v if isinstance(x, dict)] if isinstance(v, list) else []


    def messages(v):
        return [text(x) for x in v if text(x)] if isinstance(v, list) else []


    def obj(v, *wrappers):
        for _ in range(3):
            if isinstance(v, str):
                try:
                    v = json.loads(v)
                except (TypeError, ValueError):
                    return {}
            elif isinstance(v, dict):
                wrapper = next((key for key in wrappers if key in v), None)
                if not wrapper:
                    return v
                v = v[wrapper]
            else:
                return {}
        return v if isinstance(v, dict) else {}


    def minute(v):
        t = text(v)
        if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", t):
            return None
        h, m = map(int, t.split(":"))
        return h * 60 + m


    def span(s, e):
        a, b = minute(s), minute(e)
        return (a, b) if a is not None and b is not None and a < b else None


    def clock(m):
        return f"{m // 60:02d}:{m % 60:02d}"


    def day(v):
        try:
            return date.fromisoformat(text(v)).isoformat() if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text(v)) else None
        except ValueError:
            return None


    def stamp(v):
        t = text(v)
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", t):
            return None
        try:
            return datetime.fromisoformat(t)
        except ValueError:
            return None


    def overlap(a, b):
        return a and b and max(a[0], b[0]) < min(a[1], b[1])


    def matching_city(a, b):
        return text(a).removesuffix("市") == text(b).removesuffix("市")


    def duration(v):
        return v if type(v) is int and 1 <= v <= 1440 else None


    def source(v):
        return text(v) if re.fullmatch(r"https?://[^\s<>]+", text(v), re.I) else None


    def edge_time(links, a, b, when):
        if not when:
            return None
        eligible = [x for x in links if x.get("date") == when and x.get("fromSpotId") == a and x.get("toSpotId") == b
                    and duration(x.get("minutes")) and source(x.get("sourceUrl"))]
        if not eligible:
            return None
        # 多条证据按最长时长核算，保留链接供复核。
        return max(eligible, key=lambda x: x["minutes"])


    def result(status, summary, data=None):
        return {"status": status, "routeText": summary, "itineraryJson": json.dumps(data, ensure_ascii=False) if data else ""}


    async def main(args: Args) -> Output:
        transport = obj(get_param(args, "transportPlanJson"), "transportPlanJson")
        spot = obj(get_param(args, "spotSelectionJson") or get_param(args, "attractionPlanJson"),
                   "spotSelectionJson", "attractionPlanJson") or obj(transport.get("spotSelection"))
        city = text(spot.get("selectedDestination"))
        raw_days = objects(spot.get("dayPlans"))
        chosen = objects(spot.get("selectedSpots"))
        if spot.get("selectionConfirmed") is not True or not city or not raw_days or not chosen:
            return result("missing_input", "请先确认目的地、每日时段和选中的研学场馆。")
        if any(type(x.get("dayIndex")) is not int or x["dayIndex"] <= 0 for x in raw_days):
            return result("missing_input", "景点交接中的天数无效，请先修正。")
        raw_days.sort(key=lambda x: x["dayIndex"])
        if [x["dayIndex"] for x in raw_days] != list(range(1, len(raw_days) + 1)):
            return result("missing_input", "景点交接中的日序缺失或重复，请先修正。")
        conditions = obj(spot.get("conditions"))
        if transport and not matching_city(city, transport.get("destination")):
            return result("missing_input", "景点与交通交接的目的地不同，请使用同一次行程的数据。")
        old_spot = obj(transport.get("spotSelection"))
        if old_spot and {(x.get("slotId"), x.get("spotId")) for x in chosen} != {
                (x.get("slotId"), x.get("spotId")) for x in objects(old_spot.get("selectedSpots"))}:
            return result("missing_input", "场馆选择已变更，请重新核对交通接驳。")
        choice = text(get_param(args, "transportOptionId")) or text(transport.get("selectedOptionId"))
        option = next((x for x in objects(transport.get("options")) if x.get("optionId") == choice), None) if choice else None
        if choice and not option:
            return result("missing_input", "没有找到选中的交通方案，请核对编号。")
        conflicts = messages(spot.get("conflicts"))
        pending = messages(spot.get("pendingChecks")) + messages(transport.get("pendingChecks"))
        first = last = None
        if option and option.get("returnFeasibility") == "too_late":
            conflicts.append("所选交通方案按现有证据不能按时返校，需更换返程。")
        if option and option.get("usableForRouting") is True:
            first, last = stamp(option.get("firstActivityNotBefore")), stamp(option.get("lastActivityEndBy"))
            if not first or not last or first > last:
                first = last = None
                pending.append("所选交通方案的首末活动时间缺失或无效。")
        if not first or not last:
            pending.append("首日到场、末日离场及返校时间待核实。")
        if option:
            pending += messages(option.get("pendingChecks"))
        deadline = stamp(transport.get("returnDeadline"))
        arrival = stamp(option.get("schoolArrivalWithBufferAt")) if option else None
        if deadline and arrival and arrival > deadline:
            conflicts.append("所选交通方案预计到校时间（含缓冲）晚于返校截止。")
        links = objects(obj(get_param(args, "linkEvidenceJson"), "linkEvidenceJson").get("links"))
        plans = []
        seen_slots, assigned = set(), set()
        for raw_day in raw_days:
            index, date_text = raw_day["dayIndex"], day(raw_day.get("localDate"))
            label = f"第 {index} 天"
            protected = objects(raw_day.get("protectedWindows"))
            fixed_rows, timeline = [], []
            for slot in objects(raw_day.get("slots")):
                slot_id = text(slot.get("slotId"))
                if not slot_id or slot_id in seen_slots:
                    return result("missing_input", "景点交接中的时段标识缺失或重复，请先修正。")
                seen_slots.add(slot_id)
                rows = [x for x in chosen if x.get("slotId") == slot_id]
                if not rows:
                    continue
                allowed = span(slot.get("start"), slot.get("end"))
                actual = span(slot.get("availableStart"), slot.get("availableEnd"))
                if actual and allowed:
                    allowed = (max(allowed[0], actual[0]), min(allowed[1], actual[1]))
                if date_text and allowed and first and last:
                    if date_text == first.date().isoformat():
                        allowed = (max(allowed[0], first.hour * 60 + first.minute), allowed[1])
                    if date_text == last.date().isoformat():
                        allowed = (allowed[0], min(allowed[1], last.hour * 60 + last.minute))
                    if not first.date().isoformat() <= date_text <= last.date().isoformat():
                        allowed = None
                if slot.get("availabilityStatus") == "closed_for_return" or not allowed or allowed[0] >= allowed[1]:
                    conflicts.append(f"{label} {PERIODS.get(slot.get('period'), slot_id)}无可用活动窗口。")
                    allowed = None
                activities = []
                slot_fixed = []
                for spot_row in rows:
                    sid = text(spot_row.get("spotId"))
                    name = text(spot_row.get("name"))
                    key = (slot_id, sid)
                    if not sid or not name or key in assigned:
                        return result("missing_input", "选中场馆的名称或标识缺失，或同一时段出现重复。")
                    assigned.add(key)
                    fixed = span(spot_row.get("fixedStart"), spot_row.get("fixedEnd"))
                    if (spot_row.get("fixedStart") or spot_row.get("fixedEnd")) and not fixed:
                        conflicts.append(f"{label}「{name}」固定场次缺少有效起止时间。")
                    if fixed:
                        fixed_rows.append((fixed, spot_row))
                        slot_fixed.append(fixed)
                        if not allowed or fixed[0] < allowed[0] or fixed[1] > allowed[1]:
                            conflicts.append(f"{label}「{name}」固定场次超出可活动窗口。")
                        for p in protected:
                            if overlap(fixed, span(p.get("start"), p.get("end"))):
                                conflicts.append(f"{label}「{name}」与{PROTECTED.get(p.get('type'), '餐休保护时段')}冲突。")
                    if date_text and any(x.get("date") == date_text and source(x.get("sourceUrl"))
                                         for x in objects(spot_row.get("closedDates"))):
                        conflicts.append(f"{label}「{name}」有当天闭馆来源。")
                    activities.append({"spotId": sid, "name": name, "address": spot_row.get("address"),
                                       "activity": spot_row.get("activity"), "suggestedMinutes": duration(spot_row.get("suggestedMinutes")),
                                       "timeStatus": "fixed_input" if fixed else "period_draft",
                                       "start": clock(fixed[0]) if fixed else None, "end": clock(fixed[1]) if fixed else None,
                                       "sourceUrls": [x for x in messages(spot_row.get("sourceUrls")) if source(x)]})
                if allowed:
                    # 场馆建议停留时间不做硬冲突；超出净窗口时提示压缩或调整。
                    blocked = set()
                    for p in protected:
                        w = span(p.get("start"), p.get("end"))
                        if w:
                            blocked.update(range(max(allowed[0], w[0]), min(allowed[1], w[1])))
                    for a, b in slot_fixed:
                        blocked.update(range(max(allowed[0], a), min(allowed[1], b)))
                    available_minutes = allowed[1] - allowed[0] - len(blocked)
                    guess_minutes = sum((x["suggestedMinutes"] or 0) for x in activities if x["timeStatus"] == "period_draft")
                    if guess_minutes > available_minutes:
                        pending.append(f"{label} {PERIODS.get(slot.get('period'), slot_id)}建议停留合计超出剩余时段，请减项或缩短停留。")
                if len(activities) > 1 and any(x["timeStatus"] == "period_draft" for x in activities):
                    pending.append(f"{label} {PERIODS.get(slot.get('period'), slot_id)}需核对场馆之间的接驳和顺序。")
                timeline.append({"slotId": slot_id, "period": slot.get("period"),
                                 "templateStart": slot.get("start"), "templateEnd": slot.get("end"),
                                 "windowStart": clock(allowed[0]) if allowed else None,
                                 "windowEnd": clock(allowed[1]) if allowed else None,
                                 "activities": activities})
            fixed_rows.sort(key=lambda pair: pair[0])
            for i, (a, left) in enumerate(fixed_rows):
                for b, right in fixed_rows[i + 1:]:
                    if overlap(a, b):
                        conflicts.append(f"{label}「{left['name']}」与「{right['name']}」固定场次重叠。")
            for (a, left), (b, right) in zip(fixed_rows, fixed_rows[1:]):
                if left.get("spotId") == right.get("spotId") or overlap(a, b):
                    continue
                edge = edge_time(links, left.get("spotId"), right.get("spotId"), date_text)
                if not edge:
                    pending.append(f"{label}「{left['name']}」到「{right['name']}」接驳时间待核实。")
                elif a[1] + edge["minutes"] > b[0]:
                    conflicts.append(f"{label}两个固定场次之间不足以完成接驳：{edge['sourceUrl']}")
            plans.append({"dayIndex": index, "localDate": date_text, "timeline": timeline,
                          "protectedWindows": protected, "overnightWindow": raw_day.get("overnightWindow")})
        if len(assigned) != len(chosen):
            return result("missing_input", "存在没有对应活动时段的场馆，请重新确认选场数据。")
        if not all(x.get("localDate") for x in plans):
            pending.append("日期待明确，按第几天编排。")
        conflicts, pending = list(dict.fromkeys(conflicts)), list(dict.fromkeys(pending))
        status = "conflict" if conflicts else "draft_needs_verification" if pending else "draft_ready_for_review"
        data = {"schemaVersion": "itinerary-v1", "status": status, "selectedDestination": city,
                "studyDirection": spot.get("studyDirection"), "conditions": conditions, "days": plans,
                "selectedTransportOptionId": choice or None, "transportOption": option, "returnDeadline": transport.get("returnDeadline"),
                "sourceUrls": list(dict.fromkeys([x for x in messages(option.get("sourceUrls")) if source(x)] if option else [])),
                "conflicts": conflicts, "pendingChecks": pending}
        lines = [f"{city}｜逐日研学草案", "建议活动窗口和原定场次供复核，未核实的接驳不填分钟。"]
        for p in plans:
            lines.append(f"\n第 {p['dayIndex']} 天" + (f"｜{p['localDate']}" if p["localDate"] else ""))
            if not p["timeline"]:
                lines.append("未安排场馆。")
            for row in p["timeline"]:
                names = "；".join(x["name"] + (f"（原定 {x['start']}–{x['end']}）" if x["start"] else "") for x in row["activities"])
                lines.append(f"{PERIODS.get(row['period'], row['slotId'])}：{names}")
            windows = [f"{PROTECTED.get(x.get('type'), '休息')} {x['start']}–{x['end']}"
                       for x in p["protectedWindows"] if span(x.get("start"), x.get("end"))]
            if windows:
                lines.append("保留餐休：" + "；".join(windows))
        if conflicts:
            lines += ["\n需处理的冲突：", *("• " + x for x in conflicts)]
        if pending:
            lines += ["\n待核实：", *("• " + x for x in pending)]
        return result(status, "\n".join(lines), data)

    return main


def _make_budget():
    import json
    import re
    from decimal import Decimal, InvalidOperation, ROUND_FLOOR, ROUND_CEILING


    CATEGORIES = {"transport": "交通", "lodging": "住宿", "meals": "餐食", "admission": "门票与研学", "insurance": "保险", "other": "其他"}


    def get_param(args, name):
        params = getattr(args, "params", args)
        if isinstance(params, dict):
            params = params.get("params", params)
        return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


    def text(v):
        return v.strip() if isinstance(v, str) else ""


    def obj(v, *wrappers):
        for _ in range(3):
            if isinstance(v, str):
                try:
                    v = json.loads(v)
                except (TypeError, ValueError):
                    return {}
            elif isinstance(v, dict):
                wrapper = next((key for key in wrappers if key in v), None)
                if not wrapper:
                    return v
                v = v[wrapper]
            else:
                return {}
        return v if isinstance(v, dict) else {}


    def positive_count(v):
        if type(v) is int and 0 < v <= 10000:
            return v
        if re.fullmatch(r"[1-9]\d{0,4}", text(v)) and int(v) <= 10000:
            return int(v)
        return None


    def money(v):
        if isinstance(v, bool) or not isinstance(v, (str, int, float, Decimal)):
            return None
        raw = str(v).strip()
        if not re.fullmatch(r"\d{1,9}(?:\.\d{1,2})?", raw):
            return None
        try:
            return Decimal(raw)
        except InvalidOperation:
            return None


    def show(v):
        return str(v.quantize(Decimal("0.01"))) if v is not None else None


    def url(v):
        return text(v) if re.fullmatch(r"https?://[^\s<>]+", text(v), re.I) else None


    def strict_cap(conditions):
        basis = text(conditions.get("budgetBasis"))
        amount = money(conditions.get("budgetLimit"))
        if amount is not None and basis in ("per_person", "group_total"):
            return amount, basis
        budget = text(conditions.get("budget"))
        matches = re.findall(r"(人均(?:预算)?|(?:团体|全团)(?:总预算|总额)?|总预算)\s*(?:不超过|最多|上限(?:为)?|≤)\s*(\d{1,9}(?:\.\d{1,2})?)\s*元?", budget)
        if len(matches) == 1 and not re.search(r"万|千|左右|大约|约|美元|欧元|港元", budget):
            label, value = matches[0]
            return money(value), "per_person" if label.startswith("人均") else "group_total"
        return None, None


    def output(status, summary, data=None):
        return {"status": status, "budgetText": summary, "budgetReviewJson": json.dumps(data, ensure_ascii=False) if data else ""}


    async def main(args: Args) -> Output:
        itinerary = obj(get_param(args, "itineraryJson") or get_param(args, "routePlanJson"), "itineraryJson", "routePlanJson")
        quote = obj(get_param(args, "quoteJson"), "quoteJson")
        if not itinerary or not itinerary.get("selectedDestination") or not isinstance(itinerary.get("days"), list):
            return output("missing_input", "请先提供本次已选城市与路线草案，再核算报价。")
        quote_city = text(quote.get("selectedDestination"))
        if quote_city and quote_city.removesuffix("市") != text(itinerary.get("selectedDestination")).removesuffix("市"):
            return output("missing_input", "报价与行程目的地不同，请核对是哪一次出行。")
        conditions = obj(itinerary.get("conditions"))
        headcount = positive_count(conditions.get("groupSize"))
        quote_count = positive_count(quote.get("groupSize"))
        if headcount and quote_count and headcount != quote_count:
            return output("missing_input", "报价人数与需求人数不同，请核对团体人数。")
        count = headcount or quote_count
        cap, cap_basis = strict_cap(conditions)
        items = quote.get("items") if isinstance(quote.get("items"), list) else []
        rows, pending, valid_names, valid_ids, touched = [], [], set(), set(), set()
        lower, upper = Decimal(0), Decimal(0)
        priced = 0
        transport = obj(itinerary.get("transportOption"))
        transport_quote = obj(transport.get("transportQuote"))
        if transport_quote and not any(isinstance(x, dict) and x.get("category") == "transport" for x in items):
            # 上游交通只会交接已选择方案的部分或整段报价；覆盖范围仍需显式确认。
            items = list(items) + [{"itemId": "T-quote", "name": text(transport_quote.get("scope")) or "交通报价",
                                    "category": "transport", "basis": transport_quote.get("basis"),
                                    "minAmount": transport_quote.get("amount"), "maxAmount": transport_quote.get("amount"),
                                    "currency": "CNY", "sourceUrl": transport_quote.get("sourceUrl")}]
        for item in items:
            if not isinstance(item, dict):
                pending.append("有一条报价格式无效。")
                continue
            cat, iid, name = text(item.get("category")), text(item.get("itemId")), text(item.get("name"))
            basis, ccy = text(item.get("basis")), text(item.get("currency"))
            link, note = url(item.get("sourceUrl")), text(item.get("userQuoteReference"))
            if not iid or cat not in CATEGORIES or not name:
                pending.append("有一项报价缺少项目编号、名称或正确分类。")
                continue
            if iid in valid_ids or (cat, name) in valid_names:
                pending.append(f"{name}报价重复，未重复计费；请核对。")
                continue
            valid_ids.add(iid)
            valid_names.add((cat, name))
            touched.add(cat)
            record = {"itemId": iid, "category": cat, "name": name, "basis": basis or None, "sourceUrl": link, "userQuoteReference": note or None}
            if item.get("optional") is True:
                rows.append(dict(record, state="optional_excluded", groupMin=None, groupMax=None))
                continue
            a, b = money(item.get("minAmount")), money(item.get("maxAmount"))
            if a is None or b is None or a > b or ccy != "CNY" or basis not in ("per_person", "group_total") or not (link or note):
                pending.append(f"{name}需补有效人民币报价、口径与来源。")
                rows.append(dict(record, state="unknown", groupMin=None, groupMax=None))
                continue
            if basis == "per_person" and not count:
                pending.append(f"{name}是按人报价，缺少人数，暂不能计入团体小计。")
                rows.append(dict(record, state="unknown", unitMin=show(a), unitMax=show(b), groupMin=None, groupMax=None))
                continue
            quantity = count if basis == "per_person" else 1
            lo, hi = a * quantity, b * quantity
            lower += lo
            upper += hi
            priced += 1
            rows.append(dict(record, state="priced", unitMin=show(a), unitMax=show(b), groupMin=show(lo), groupMax=show(hi)))
        coverage = obj(quote.get("coverage"))
        for key, category in CATEGORIES.items():
            entry = obj(coverage.get(key))
            if entry.get("state") == "not_applicable" and text(entry.get("reason")) and key not in touched:
                continue
            if entry.get("state") == "complete" and any(row["category"] == key and row["state"] == "priced" for row in rows):
                continue
            pending.append(f"{category}费用范围待确认。")
        complete = not pending and bool(rows) and priced > 0
        per_lo = (lower / count).quantize(Decimal("0.01"), rounding=ROUND_FLOOR) if priced and count else None
        per_hi = (upper / count).quantize(Decimal("0.01"), rounding=ROUND_CEILING) if priced and count else None
        limit_group = cap * count if cap is not None and cap_basis == "per_person" and count else cap if cap_basis == "group_total" else None
        if limit_group is not None and priced and lower > limit_group:
            status = "over_budget"
        elif not complete:
            status = "pending_quotes"
        elif limit_group is None:
            status = "missing_budget_basis"
        elif upper <= limit_group:
            status = "within_budget"
        else:
            status = "range_crosses_limit"
        data = {"schemaVersion": "budget-review-v1", "status": status,
                "selectedDestination": itinerary["selectedDestination"], "currency": "CNY", "groupSize": count,
                "budgetLimit": show(cap), "budgetBasis": cap_basis, "coverageComplete": complete, "rows": rows,
                "knownGroupMin": show(lower) if priced else None, "knownGroupMax": show(upper) if priced else None,
                "knownPerPersonMin": show(per_lo), "knownPerPersonMax": show(per_hi),
                "groupTotalMin": show(lower) if complete else None, "groupTotalMax": show(upper) if complete else None,
                "perPersonMin": show(per_lo) if complete else None, "perPersonMax": show(per_hi) if complete else None,
                "pendingChecks": list(dict.fromkeys(pending))}
        label = {"over_budget": "已知费用下限已超预算，先调整主要开支。",
                 "pending_quotes": "仍有费用未核实，暂不能判断总预算。",
                 "missing_budget_basis": "已完成费用核算，仍需核对预算上限、口径或人数。",
                 "within_budget": "按当前完整报价，费用区间在预算内。",
                 "range_crosses_limit": "费用区间跨越上限，请先确认实际报价。"}[status]
        lines = [f"{itinerary['selectedDestination']}｜师生团体费用核算", label]
        if priced:
            title = "团体总额" if complete else "已知团体小计"
            lines.append(f"{title}：{show(lower)}–{show(upper)} 元。")
            if count:
                lines.append(f"按 {count} 人分摊：{show(per_lo)}–{show(per_hi)} 元/人。")
        for row in rows:
            if row["state"] == "priced":
                lines.append(f"• {row['name']}：{row['groupMin']}–{row['groupMax']} 元（团体额）。")
            else:
                note = "自愿项，未计入" if row["state"] == "optional_excluded" else "待核实，未计入"
                lines.append(f"• {row['name']}：{note}。")
        if pending:
            lines += ["待核实：", *("• " + item for item in data["pendingChecks"])]
        return output(status, "\n".join(lines), data)

    return main


async def compute_journey(args):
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
    summary = "\n\n".join((transport["transportText"], route["routeText"], budget["budgetText"]))
    return bundle, "handoff_ready", summary



async def main(args: Args) -> Output:
    bundle, state, message = await compute_journey(args)
    return {"status": state, "journeyJson": dump(bundle) if state == "handoff_ready" else "",
            "analysisText": banner(bundle, message)}

