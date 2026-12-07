import hashlib
import json
import re
import unicodedata
from datetime import date, datetime
from urllib.parse import urlsplit


def param(args, key):
    p = getattr(args, "params", args)
    if isinstance(p, dict):
        p = p.get("params", p)
    return p.get(key) if isinstance(p, dict) else getattr(p, key, None)


def obj(v, *keys):
    for _ in range(5):
        if isinstance(v, str):
            try:
                v = json.loads(v)
            except ValueError:
                return {}
        elif isinstance(v, dict):
            key = next((k for k in keys if k in v), None)
            if not key:
                return v
            v = v[key]
        else:
            return {}
    return v if isinstance(v, dict) else {}


def clean(v):
    return v.strip() if isinstance(v, str) else ""


def rows(v):
    return [x for x in v if isinstance(x, dict)] if isinstance(v, list) else []


def msgs(v):
    return [x.strip() for x in v if isinstance(x, str) and x.strip()] if isinstance(v, list) else []


def constraint_key(v):
    normalized = unicodedata.normalize("NFKC", clean(v))
    return re.sub(r"\s+", "", normalized).rstrip("。.!！；;")


def dump(v):
    return json.dumps(v, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(v):
    return hashlib.sha256(dump(v).encode("utf-8")).hexdigest() if v else None


def source(v):
    u = clean(v)
    if not re.fullmatch(r"https?://[^\s<>]+", u, re.I):
        return ""
    try:
        p = urlsplit(u)
        return u if p.hostname and not (p.username or p.password) else ""
    except ValueError:
        return ""


def stamp(v):
    v = clean(v)
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", v):
        return None
    try:
        return datetime.fromisoformat(v)
    except ValueError:
        return None


def day(v):
    v = clean(v)
    try:
        return date.fromisoformat(v).isoformat() if re.fullmatch(r"\d{4}-\d{2}-\d{2}", v) else ""
    except ValueError:
        return ""


def hm(v):
    v = clean(v)
    if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", v):
        return None
    h, m = map(int, v.split(":"))
    return h * 60 + m


def span(a, b):
    a, b = hm(a), hm(b)
    return (a, b) if a is not None and b is not None and a < b else None


def overlap(a, b):
    return a and b and max(a[0], b[0]) < min(a[1], b[1])


def city(v):
    return clean(v).removesuffix("市")


def positive(v):
    if type(v) is int:
        return v if v > 0 else None
    v = clean(v)
    return int(v) if re.fullmatch(r"[1-9]\d{0,5}", v) else None



def _handoff_merge(args, fields):
    params = getattr(args, "params", args)
    if isinstance(params, dict) and isinstance(params.get("params"), dict):
        params = params["params"]

    def read(name):
        return params.get(name) if isinstance(params, dict) else getattr(params, name, None)

    envelope = read("handoffJson")
    if isinstance(envelope, str):
        envelope = envelope.strip().lstrip("\ufeff")
        try:
            envelope = json.loads(envelope)
        except (TypeError, ValueError):
            # 超星对话框可能把 JSON 的双引号排版成 U+201C/U+201D。
            try:
                envelope = json.loads(envelope.translate({0x201C: 0x22, 0x201D: 0x22}))
            except (TypeError, ValueError):
                return args
    if not isinstance(envelope, dict):
        return args
    merged = {}
    for name in fields:
        explicit = read(name)
        if explicit is None or (isinstance(explicit, str) and not explicit.strip()):
            if name in envelope:
                merged[name] = envelope[name]
        else:
            merged[name] = explicit
    return merged


async def main(args: Args) -> Output:
    args = _handoff_merge(args, ('itineraryJson', 'routePlanJson', 'transportPlanJson', 'spotSelectionJson', 'budgetReviewJson', 'budgetReportJson', 'verificationEvidenceJson'))
    route = obj(param(args, "itineraryJson") or param(args, "routePlanJson"), "itineraryJson", "routePlanJson")
    transport = obj(param(args, "transportPlanJson"), "transportPlanJson")
    spot = obj(param(args, "spotSelectionJson"), "spotSelectionJson") or obj(transport.get("spotSelection"))
    budget = obj(param(args, "budgetReviewJson") or param(args, "budgetReportJson"), "budgetReviewJson", "budgetReportJson")
    evidence = obj(param(args, "verificationEvidenceJson"), "verificationEvidenceJson")
    checks = []

    def add(category, state, message, recommendation="", urls=()):
        record = {"category": category, "status": state, "message": message,
                  "recommendation": recommendation, "sourceUrls": list(dict.fromkeys(source(u) for u in urls if source(u)))}
        if record not in checks:
            checks.append(record)

    days = rows(route.get("days"))
    destination = clean(route.get("selectedDestination"))
    if not destination or not days:
        message = "还没有可复核的逐日路线。请先补齐目的地、每天安排和已选场馆。"
        return {"status": "missing_input", "feasibilityText": message,
                "feasibilityJson": dump({"schemaVersion": "feasibility-v1", "status": "missing_input", "checks": []})}

    conditions = obj(route.get("conditions"))
    group = positive(conditions.get("groupSize"))
    other_cities = [city(spot.get("selectedDestination")), city(transport.get("destination")),
                    city(budget.get("selectedDestination") or budget.get("destination"))]
    for other in other_cities:
        if other and other != city(destination):
            add("data", "conflict", "交接数据包含不同目的地。", "按本次目的地重新获取交通、景点和预算数据。")
            break
    routed_spots = set()
    for problem in msgs(route.get("conflicts")) + msgs(spot.get("conflicts")):
        add("route", "conflict", problem, "调整相关活动后重新排程。")
    upstream_pending = msgs(route.get("pendingChecks"))

    opening_rows = rows(evidence.get("venues"))
    closing_rows = rows(spot.get("selectedSpots"))
    transfer_rows = rows(evidence.get("links"))
    for i, plan in enumerate(days, 1):
        n = positive(plan.get("dayIndex")) or i
        local = day(plan.get("localDate"))
        label = f"第 {n} 天"
        if not local:
            add("dates", "pending", f"{label}缺少具体日期。", "确认年月日后核对开放和预约。")
        scheduled = []
        protected = rows(plan.get("protectedWindows"))
        if not any(span(w.get("start"), w.get("end")) for w in protected):
            add("routine", "pending", f"{label}缺少明确的餐休保护窗口。")
        for slot in rows(plan.get("timeline")):
            for event in rows(slot.get("activities")):
                sid = clean(event.get("spotId"))
                name = clean(event.get("name")) or "未命名场馆"
                if sid and clean(slot.get("slotId")):
                    routed_spots.add((clean(slot["slotId"]), sid))
                clock = span(event.get("start"), event.get("end"))
                if clock:
                    scheduled.append((clock, sid, name))
                    window = span(slot.get("windowStart"), slot.get("windowEnd"))
                    if window and (clock[0] < window[0] or clock[1] > window[1]):
                        add("time", "conflict", f"{label}「{name}」超出可活动窗口。", "移至可用时段。")
                    if any(overlap(clock, span(w.get("start"), w.get("end"))) for w in protected):
                        add("routine", "conflict", f"{label}「{name}」与餐休重叠。", "保留餐休，调整场次。")
                matches = [e for e in opening_rows if local and sid and clean(e.get("spotId")) == sid and e.get("date") == local and source(e.get("sourceUrl"))]
                closed = [e for e in matches if e.get("openingStatus") == "closed"]
                closed += [e for s in closing_rows if sid and s.get("spotId") == sid for e in rows(s.get("closedDates"))
                           if local and e.get("date") == local and source(e.get("sourceUrl"))]
                if closed:
                    add("opening", "conflict", f"{label}「{name}」有当天闭馆记录。", "更换日期或改用备选场馆。", [e["sourceUrl"] for e in closed])
                elif not clock:
                    add("opening", "pending", f"{label}「{name}」尚无确定参访时间，无法核对开放窗口。")
                else:
                    intervals = [(span(e.get("openStart"), e.get("openEnd")), e["sourceUrl"]) for e in matches if e.get("openingStatus") == "open"]
                    intervals = [(w, u) for w, u in intervals if w]
                    eligible = [u for w, u in intervals if w[0] <= clock[0] and clock[1] <= w[1]]
                    if eligible:
                        add("opening", "verified", f"{label}「{name}」场次在已有开放窗口内。", "", eligible)
                    elif intervals and any(e.get("allWindowsConfirmed") is True for e in matches):
                        add("opening", "conflict", f"{label}「{name}」不在已知完整开放窗口内。", "调整场次。", [u for w, u in intervals])
                    else:
                        add("opening", "pending", f"{label}「{name}」开放窗口待核实。")
                booking_matches = [e for e in matches if
                                   (clock and span(e.get("bookingStart"), e.get("bookingEnd")) == clock)
                                   or e.get("bookingAllDay") is True]
                negative = [e["sourceUrl"] for e in booking_matches if e.get("bookingStatus") == "unavailable"
                            or (group and positive(e.get("capacity")) and positive(e["capacity"]) < group)]
                confirmed = [e["sourceUrl"] for e in booking_matches if group and clock
                             and e.get("bookingStatus") in ("confirmed", "not_required")
                             and positive(e.get("capacity")) and positive(e["capacity"]) >= group]
                if negative:
                    add("booking", "conflict", f"{label}「{name}」团体预约不可用或容量不足。", "核对分组、换场次或改备选。", negative)
                elif confirmed:
                    add("booking", "verified", f"{label}「{name}」有匹配场次及人数的接待依据。", "", confirmed)
                else:
                    add("booking", "pending", f"{label}「{name}」团体预约、人数或场次待核实。")
        scheduled.sort()
        for j, (a, sa, na) in enumerate(scheduled):
            for b, sb, nb in scheduled[j + 1:]:
                if overlap(a, b):
                    add("time", "conflict", f"{label}「{na}」和「{nb}」的场次重叠。", "保留优先场次，另一个改期。")
        for (a, sa, na), (b, sb, nb) in zip(scheduled, scheduled[1:]):
            if not sa or not sb or sa == sb or overlap(a, b):
                continue
            edges = [e for e in transfer_rows if local and e.get("date") == local and e.get("fromSpotId") == sa
                     and e.get("toSpotId") == sb and positive(e.get("minutes")) and source(e.get("sourceUrl"))]
            if not edges:
                add("transfer", "pending", f"{label}「{na}」到「{nb}」的接驳待核实。")
            else:
                edge = max(edges, key=lambda e: positive(e["minutes"]))
                if a[1] + positive(edge["minutes"]) > b[0]:
                    add("transfer", "conflict", f"{label}「{na}」到「{nb}」的场次间隔不够接驳。", "增加间隔或换场次。", [edge["sourceUrl"]])
                else:
                    add("transfer", "verified", f"{label}「{na}」到「{nb}」留有已有证据所需接驳时长。", "", [edge["sourceUrl"]])
    chosen_spots = {(clean(s.get("slotId")), clean(s.get("spotId"))) for s in closing_rows
                    if clean(s.get("slotId")) and clean(s.get("spotId"))}
    if chosen_spots and routed_spots != chosen_spots:
        add("data", "conflict", "路线和已选场馆清单不一致。", "用最新场馆清单重新排程。")
    if not routed_spots:
        add("route", "pending", "未找到已排入路线的场馆。")

    option_id = clean(route.get("selectedTransportOptionId"))
    option = next((o for o in rows(transport.get("options")) if option_id and o.get("optionId") == option_id), {})
    embedded = obj(route.get("transportOption"))
    if embedded and option_id and embedded.get("optionId") == option_id and not transport:
        option = embedded
    if option and embedded and option != embedded:
        add("data", "conflict", "所选交通数据与排程使用的版本不一致。", "用最新交通数据重新排程。")
    deadline = stamp(transport.get("returnDeadline") or route.get("returnDeadline"))
    route_deadline = stamp(route.get("returnDeadline"))
    if deadline and route_deadline and deadline != route_deadline:
        add("data", "conflict", "交通数据和路线的返校截止不同。", "确认最新返校要求后重新排程。")
    buffered_arrival = stamp(option.get("schoolArrivalWithBufferAt"))
    known_arrival = buffered_arrival or stamp(option.get("schoolArrivalAt")) or stamp(obj(option.get("inbound")).get("arriveAt"))
    urls = msgs(option.get("sourceUrls"))
    if option.get("returnFeasibility") == "too_late" or (deadline and known_arrival and known_arrival >= deadline):
        add("return", "conflict", "已选返程按当前数据无法在截止前到校。", "改用更早的返程或调整最后活动。", urls)
    elif buffered_arrival and deadline and option.get("returnFeasibility") == "fits" and any(source(u) for u in urls):
        add("return", "verified", "按已提供的接驳和缓冲，到校时间早于返校截止。", "", urls)
        capacity = obj(evidence.get("transportCapacity"))
        if (capacity.get("optionId") == option_id and group and positive(capacity.get("confirmedSeats"))
                and source(capacity.get("sourceUrl")) and day(capacity.get("outboundDate")) == day(transport.get("outboundDate"))
                and day(capacity.get("inboundDate")) == day(transport.get("inboundDate"))
                and day(transport.get("outboundDate")) and day(transport.get("inboundDate"))):
            seats = positive(capacity["confirmedSeats"])
            if seats < group:
                add("capacity", "conflict", "已确认交通名额少于本次人数。", "增补名额或更换交通方案。", [capacity["sourceUrl"]])
            else:
                add("capacity", "verified", "有与所选日期和方案匹配的交通名额依据。", "", [capacity["sourceUrl"]])
        else:
            add("capacity", "pending", "交通团体余量或包车确认待核实。")
    else:
        add("return", "pending", "无法确认按时返校；需要所选班次、末段到校接驳、缓冲及准确截止。", "先确认到校时间，不能用到站时间替代。", urls)

    if evidence.get("weatherRelevant") is True:
        add("weather", "pending", "户外项目请临近出行复核天气和场地通知。")

    budget_status = clean(budget.get("status"))
    budget_group = positive(budget.get("groupSize"))
    if budget_group and group and budget_group != group:
        add("data", "conflict", "预算人数与本次路线人数不一致。", "按最新人数重新核算预算。")
    elif budget_status in ("over_budget", "definitely_over", "known_over_budget", "over_cap"):
        add("budget", "conflict", "已核算费用超出明确预算上限。", "优先重新报价或调整费用占比最高的项目。")
    elif budget_status in ("within_budget", "fits_budget", "under_budget", "within_cap") and budget.get("coverageComplete") is True:
        add("budget", "verified", "预算节点报告费用处在已确认的预算口径内。")
    else:
        add("budget", "pending", "预算仍需核对完整报价、人数或人均／总额口径。")
    handled_constraints = {constraint_key(conditions.get(field)) for field in ("budget", "returnBy")}
    for constraint in dict.fromkeys(msgs(conditions.get("hardConstraints"))):
        key = constraint_key(constraint)
        if key and key not in handled_constraints:
            add("hard_constraint", "pending", f"需核对出行要求：{constraint}", "请带队老师确认安排与依据。")
    has_budget_and_capacity = all(any(c["category"] == category and c["status"] == "verified" for c in checks)
                                  for category in ("budget", "capacity"))
    for problem in upstream_pending:
        # 只清除已有明确后续证据的通用提示，保留上游其余未解决项。
        if has_budget_and_capacity and problem in {
            "核实团体余量和有效报价；交通费需与住宿、餐饮等合并核算总预算",
            "团体余量、票价有效性及订票条件",
        }:
            continue
        add("route", "pending", problem)

    counts = {k: sum(c["status"] == k for c in checks) for k in ("conflict", "pending", "verified")}
    status = "conflict" if counts["conflict"] else "needs_verification" if counts["pending"] else "reviewed"
    lines = [f"{destination}｜行程可行性复核", f"冲突 {counts['conflict']} 项 · 待核实 {counts['pending']} 项 · 有依据 {counts['verified']} 项"]
    for state, label in (("conflict", "优先处理"), ("pending", "待核实"), ("verified", "有依据")):
        group_rows = [c for c in checks if c["status"] == state]
        if group_rows:
            lines += ["", label + "："]
            for c in group_rows:
                lines.append("• " + c["message"] + ((" " + c["recommendation"]) if c["recommendation"] else ""))
    data = {"schemaVersion": "feasibility-v1", "status": status, "selectedDestination": destination,
            "routeDigest": digest(route), "budgetDigest": digest(budget), "transportDigest": digest(transport),
            "spotDigest": digest(spot), "counts": counts, "checks": checks,
            "sourceUrls": list(dict.fromkeys(u for c in checks for u in c["sourceUrls"]))}
    return {"status": status, "feasibilityJson": dump(data), "feasibilityText": "\n".join(lines)}
