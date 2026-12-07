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
    args = _handoff_merge(args, ('itineraryJson', 'routePlanJson', 'quoteJson'))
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
