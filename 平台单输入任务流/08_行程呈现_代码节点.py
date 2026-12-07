import csv
import hashlib
import io
import json
import re
from urllib.parse import urlsplit

PERIODS = {"MORNING": "上午", "AFTERNOON": "下午", "EVENING": "晚上"}
REST = {"breakfast": "早餐", "lunch": "午餐", "dinner": "晚餐", "lunchRest": "午休",
        "midday_rest": "午休", "lunch_rest": "午休", "rest": "休息", "sleep": "睡眠"}
BUDGET_LABEL = {"over_budget": "已知费用超上限", "pending_quotes": "报价不齐",
                "missing_budget_basis": "预算口径待确认", "within_budget": "按已有完整报价在预算内",
                "range_crosses_limit": "报价区间跨越上限"}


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
    t = clean(v)
    return t.replace("T", " ") if re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", t) else ""


def hm(v):
    v = clean(v)
    return v if re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", v) else ""


def money(v):
    if type(v) in (int, float):
        v = str(v)
    v = clean(v)
    return v if re.fullmatch(r"\d+(?:\.\d{1,4})?", v) else ""


def interval(a, b):
    a, b = money(a), money(b)
    return (a if a == b else a + "–" + b) if a and b else ""


def csv_safe(v):
    s = str(v) if v is not None else ""
    # 选项或场馆名称可能是用户输入；防止 Excel 将内容当作公式执行。
    return "'" + s if s.lstrip().startswith(("=", "+", "-", "@", "＝", "＋", "－", "＠")) or s.startswith(("\t", "\r", "\n")) else s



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
    args = _handoff_merge(args, ('itineraryJson', 'routePlanJson', 'transportPlanJson', 'spotSelectionJson', 'budgetReviewJson', 'budgetReportJson', 'feasibilityJson'))
    route = obj(param(args, "itineraryJson") or param(args, "routePlanJson"), "itineraryJson", "routePlanJson")
    transport = obj(param(args, "transportPlanJson"), "transportPlanJson")
    spot = obj(param(args, "spotSelectionJson"), "spotSelectionJson") or obj(transport.get("spotSelection"))
    budget = obj(param(args, "budgetReviewJson") or param(args, "budgetReportJson"), "budgetReviewJson", "budgetReportJson")
    review = obj(param(args, "feasibilityJson"), "feasibilityJson")
    city = clean(route.get("selectedDestination"))
    days = rows(route.get("days"))
    if not city or not days:
        return {"status": "missing_input", "itineraryText": "请先生成逐日路线，再整理研学清单。", "exportDataJson": ""}
    conflict, pending, urls = msgs(route.get("conflicts")), [], []
    same_review = (review.get("schemaVersion") == "feasibility-v1" and
                   review.get("selectedDestination") == city and review.get("routeDigest") == digest(route) and
                   review.get("budgetDigest") == digest(budget) and review.get("transportDigest") == digest(transport) and
                   review.get("spotDigest") == digest(spot) and review.get("status") in
                   ("conflict", "needs_verification", "reviewed"))
    if same_review:
        for check in rows(review.get("checks")):
            message = clean(check.get("message"))
            recommendation = clean(check.get("recommendation"))
            if message and check.get("status") == "conflict":
                conflict.append(message + ((" " + recommendation) if recommendation else ""))
            elif message and check.get("status") == "pending":
                pending.append(message)
            urls.extend(msgs(check.get("sourceUrls")))
    else:
        pending.append("缺少适用于当前路线和预算的可行性复核，请重新复核。")
        pending.extend(msgs(route.get("pendingChecks")))
    option_id = clean(route.get("selectedTransportOptionId"))
    route_option = obj(route.get("transportOption"))
    option = next((o for o in rows(transport.get("options")) if option_id and o.get("optionId") == option_id), {})
    if route_option and option and route_option != option:
        conflict.append("交通方案与逐日排程中的版本不同，请更新后复核。")
    if option_id and transport and not option:
        conflict.append("交通数据已变更，找不到路线所用的方案，请更新后复核。")
    option = route_option or option
    if not option or not option_id:
        pending.append("所选交通及到校时间待确认。")
    elif option.get("returnFeasibility") == "too_late":
        conflict.append("当前交通方案不能在截止前到校。")

    budget_city = clean(budget.get("selectedDestination"))
    spot_city = clean(spot.get("selectedDestination"))
    if any(c and c.removesuffix("市") != city.removesuffix("市") for c in (budget_city, spot_city, clean(transport.get("destination")))):
        conflict.append("预算、场馆或交通中的目的地与逐日路线不一致。")
        if budget_city and budget_city.removesuffix("市") != city.removesuffix("市"):
            budget = {}
    if budget.get("status") == "over_budget":
        conflict.append("现有费用已超出上限，请调整后再确认。")
    if budget.get("status") != "within_budget" or budget.get("coverageComplete") is not True:
        pending.extend(msgs(budget.get("pendingChecks")) or ["团体总费用与人均费用待核实。"])
    conditions = obj(route.get("conditions"))
    group = conditions.get("groupSize")
    group = str(group) if type(group) is int and group > 0 else clean(group)
    direction = clean(route.get("studyDirection"))
    date_note = clean(conditions.get("travelDateExact") or conditions.get("travelDate"))
    deadline = stamp(route.get("returnDeadline") or transport.get("returnDeadline")) or clean(conditions.get("returnBy"))
    title = f"{city}师生研学清单"
    condition_line = " · ".join(x for x in (date_note, (group + " 人") if group.isdigit() else "",
                                                (f"研学方向：{direction}") if direction else "") if x)
    body = ["", "一、逐日安排"]
    csv_rows = []
    for i, d in enumerate(days, 1):
        idx = d.get("dayIndex")
        idx = idx if type(idx) is int and idx > 0 else i
        label = f"第 {idx} 天"
        when = clean(d.get("localDate"))
        body.append(f"\n{label}" + (f"｜{when}" if when else "｜日期待确认"))
        if not when:
            pending.append(f"{label}日期待确认。")
        num = 0
        for period in rows(d.get("timeline")):
            period_label = PERIODS.get(clean(period.get("period")), clean(period.get("slotId")) or "时间待定")
            for event in rows(period.get("activities")):
                num += 1
                name = clean(event.get("name")) or "未命名场馆"
                activity, address = clean(event.get("activity")), clean(event.get("address"))
                start, end = hm(event.get("start")), hm(event.get("end"))
                time = f"{start}–{end}" if start and end and start < end else period_label
                note = "原定场次，按复核结果确认" if start and end and start < end else "具体时刻待确认"
                if note == "具体时刻待确认":
                    pending.append(f"{label}「{name}」具体时刻待确认。")
                body.append(f"• {time}｜{name}（{note}）")
                if address:
                    body.append(f"  地址：{address}")
                if activity:
                    body.append(f"  研学任务：{activity}")
                event_urls = [u for u in msgs(event.get("sourceUrls")) if source(u)]
                urls.extend(event_urls)
                csv_rows.append([idx, when, time, "场馆", name, address, activity, note, " ".join(event_urls)])
        if not num:
            body.append("当天尚未列出研学活动。")
        for rest in rows(d.get("protectedWindows")) + ([d["overnightWindow"]] if isinstance(d.get("overnightWindow"), dict) else []):
            start, end = hm(rest.get("start")), hm(rest.get("end"))
            if start and end and start != end:
                name = REST.get(clean(rest.get("type")), "休息")
                time = f"{start}–{end}" + ("（跨夜）" if end < start else "")
                body.append(f"• {time}｜{name}")
                csv_rows.append([idx, when, time, "餐休", name, "", "", "保留时段", ""])

    body += ["", "二、集合、交通与返校"]
    mode = clean(option.get("mode"))
    if mode:
        body.append(f"已选交通：{mode}")
    school = clean(transport.get("schoolNameOrAddress"))
    if school:
        body.append(f"到校地点：{school}")
    meeting = obj(conditions.get("meeting"))
    meeting_place, meeting_at = clean(meeting.get("location")), stamp(meeting.get("at"))
    body.append("集合：" + (f"{meeting_at}，{meeting_place}" if meeting_at and meeting_place else "时间、地点待带队老师确认"))
    if not (meeting_at and meeting_place):
        pending.append("集合时间和地点待带队老师确认。")
    if deadline:
        body.append("返校截止：" + deadline)
    if stamp(option.get("schoolArrivalWithBufferAt")) and option.get("returnFeasibility") == "fits":
        body.append("按已有证据预计到校（含预留）：" + stamp(option["schoolArrivalWithBufferAt"]))
    else:
        body.append("预计到校时间：待核实")
    urls.extend(msgs(option.get("sourceUrls")))
    urls.extend(msgs(route.get("sourceUrls")))

    body += ["", "三、费用（人民币）"]
    if budget.get("status") in BUDGET_LABEL:
        body.append(BUDGET_LABEL[budget["status"]])
    for a, b, label in (("groupTotalMin", "groupTotalMax", "团体总额"), ("perPersonMin", "perPersonMax", "人均总额")):
        total = interval(budget.get(a), budget.get(b)) if budget.get("coverageComplete") is True else ""
        body.append(f"{label}：" + (total + " 元" if total else "待核实"))
    if budget.get("coverageComplete") is not True:
        for a, b, label in (("knownGroupMin", "knownGroupMax", "已知团体小计"), ("knownPerPersonMin", "knownPerPersonMax", "已知人均小计")):
            total = interval(budget.get(a), budget.get(b))
            if total:
                body.append(f"{label}：{total} 元（仅含已核算项目）")
    for item in rows(budget.get("rows")):
        name = clean(item.get("name"))
        if not name:
            continue
        amount = interval(item.get("groupMin"), item.get("groupMax"))
        value = (amount + " 元（团体额）") if amount and item.get("state") == "priced" else (
            "自愿项，未计入" if item.get("state") == "optional_excluded" else "待核实")
        body.append(f"• {name}：{value}")
        item_source = source(item.get("sourceUrl"))
        if item_source:
            urls.append(item_source)
        csv_rows.append(["", "", "", "费用", name, "", value, "", item_source])
    conflict, pending, urls = (list(dict.fromkeys(x)) for x in (conflict, pending, [source(u) for u in urls if source(u)]))
    if conflict or pending:
        body += ["", "四、带队老师待办"]
        for row in conflict:
            body.append("• 先处理：" + row)
        for row in pending:
            body.append("• 待核实：" + row)
    if urls:
        body += ["", "来源", *urls]
    status = "conflict" if conflict else "needs_verification" if pending else "reviewed_draft"
    labels = {"conflict": "有冲突｜核对用草案", "needs_verification": "待核实｜讨论用草案", "reviewed_draft": "已复核｜待带队老师确认"}
    result = "\n".join([title, labels[status], *([condition_line] if condition_line else []), *body])
    csv_buffer = io.StringIO(newline="")
    writer = csv.writer(csv_buffer)
    writer.writerow(["日序", "日期", "时间或时段", "类型", "项目", "地点", "内容或费用", "备注", "来源"])
    writer.writerow(["", "", "", "状态", title, "", labels[status], "", ""])
    for row in csv_rows:
        writer.writerow([csv_safe(v) for v in row])
    export = {"schemaVersion": "itinerary-export-v1", "status": status, "title": title, "wordText": result,
              "excelCsv": csv_buffer.getvalue(), "pendingChecks": pending, "conflicts": conflict, "sourceUrls": urls}
    return {"status": status, "itineraryText": result, "exportDataJson": dump(export)}
