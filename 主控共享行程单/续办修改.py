"""Preview and apply explicitly confirmed edits to the current trip."""

import hashlib
import json
import re
import unicodedata
from datetime import date, timedelta
from decimal import Decimal

from 行程状态 import StateError, apply_confirmation, load_state, record_artifact
from 角色分派 import plan
from 角色执行 import execute


UPDATE_APPROVALS = {"确认修改", "确认修改行程"}
_CANCEL = {"不用改", "不改了", "不修改", "无需修改", "取消", "取消修改"}
_PASS = _CANCEL | {"结束", "完成", "谢谢", "不用了"}
_UNCHANGED = re.compile(r"(?:其他|其余|别的)(?:条件|安排|项目)?(?:都|一律)?(?:不变|不改|不用改|照旧|保持不变|保持原样)|(?:预算|(?:出行|出发)?日期|目的地)(?:保持不变|不变|不改|不用改)")
_ACTION = re.compile(r"改期(?:成|为|到|至)?|改(?:成|为|到|至)?|(?:调整|修改|变更|换|设|定)(?:成|为|到|至)|变为")
_MONEY_LABEL = re.compile(r"(?:人均|每人|按人|团体总额|团体总预算|全团|总预算|预算|总额|[¥￥])")
_PREFIX = r"(?:把|将|再|也|顺便|请|想|我想|我们想|这次|此次|本次|刚才|先前|原来|的)*"
_DEST = re.compile(r"^" + _PREFIX + r"(?:目的地(?:城市)?|研学城市|目的城市|城市)(?:也|再|请|给我)*")
_DATE = re.compile(r"^" + _PREFIX + r"(?:(?:出发|出行|研学|旅行)?日期|(?:出发|出行|研学)时间)(?:也|再|请|给我)*")
_DATE_FORM = re.compile(r"(\d{4})(?:[-/.]|年)(\d{1,2})(?:[-/.]|月)(\d{1,2})(?:日|号)?")
_RELATIVE = re.compile(r"(?:本周|这周|下周|下下周|本星期|这星期|下星期|下下星期)[一二三四五六日天末]|今天|明天|后天|(?:这个|下个)?周末")
_BUDGET_FIELDS = {"budget", "budgetLimit", "budgetBasis"}
_UNKNOWN_CITY = {"待定", "未定", "未确认", "还没定", "没定", "先不选", "暂不选", "先待定"}
_AMBIGUOUS = re.compile(r"或者|或是|二选一|还是|可以吗|行不行|比较|哪一个|哪个|之一|再看看|再考虑|不确定")
_NEGATED_EDIT = re.compile(r"(?:不要|不想|不能|不必|不打算|不用|不需要|别|暂不|并非)[^，,。;；]{0,24}(?:改|调整|换|提前|推迟|延后|往后)")
_OUTPUT = {"06": ("budget", "budgetReviewJson", "budgetText"),
           "07": ("review", "feasibilityJson", "feasibilityText"),
           "08": ("presentation", "exportDataJson", "itineraryText")}
_SMALL_COUNTS = dict(zip("一二三四五六七八九十", range(1, 11)), 两=2)


def _normalized(text):
    return unicodedata.normalize("NFKC", text).strip() if isinstance(text, str) else ""


def _trusted_state(raw):
    """Only a prior, current workflow state can be used for continuation."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except (ValueError, RecursionError):
            raw = None
    if not isinstance(raw, dict) or raw.get("schemaVersion") != "trip-state-v1":
        raise StateError("missing_trip", "请在原来的研学行程单内修改条件。")
    return load_state(raw)


def _digest(trip_id, revision, changes):
    # This binds the preview to one trip, revision and payload; the caller must
    # still supply the prior node's trusted output, not visitor-supplied JSON.
    obj = {"tripId": trip_id, "revision": revision, "changes": changes}
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _clauses(text):
    text = re.sub(r"(?<!\d)(\d{1,3}(?:,\d{3})+)(?!\d)", lambda m: m[0].replace(",", ""), text)
    text = re.sub(r"(?:并且|同时|然后|以及|并|和)(?=(?:把|将|顺便|再|也)?(?:预算|人均预算|总预算|目的地|研学城市|出发日期|出行日期|日期))", ",", text)
    return [clause.strip(" \t。.") for clause in re.split(r"[,;。!？?、\n]", text) if clause.strip(" \t。.")]


def _action_tail(clause):
    if _NEGATED_EDIT.search(clause) or re.search(r"不(?:修改|调整|更改)", clause):
        return "", ""
    action = next(reversed(list(_ACTION.finditer(clause))), None)
    return (clause[:action.start()], clause[action.end():]) if action else ("", clause)


def _basis(value):
    found = set()
    if re.search(r"人均|每人|按人|按人头|/人", value):
        found.add("per_person")
    if re.search(r"团体|全团|总预算|总额|总计|合计", value):
        found.add("group_total")
    return found


def _budget(clause, old_basis):
    if _AMBIGUOUS.search(clause) or re.search(r"左右|上下|大概|大约|约莫|大抵|预估|约|之间|区间|美元|欧元|港元|日元", clause):
        return None, "请给一个明确的预算上限，例如「预算改成人均不超过450元」。"
    before, target = _action_tail(clause)
    if not target:
        return None, "请确认是要保留原预算，还是填写新的预算上限。"
    target_basis = _basis(target)
    known_basis = _basis(before.split("从", 1)[0])
    basis = target_basis or known_basis
    if len(basis) > 1:
        return None, "这个金额是人均上限还是全团总额？"
    scope = next(iter(basis), old_basis)
    if scope not in {"per_person", "group_total"}:
        return None, "这个金额是人均上限还是全团总额？例如「人均不超过450元」。"
    target = re.sub(r"上限(?:为|是)?|不得超过|不超过|不高于|最多|不多于|不大于|≤|最高|控制在|人民币|人均|每人|按人头|按人|团体|全团|总预算|总额|总计|合计|预算|/人|以内|以下|为|是|[:¥￥\s]", "", target)
    match = re.fullmatch(r"(\d{1,9}(?:\.\d{1,2})?)(万元|万|元|块钱|块)?", target)
    if not match:
        return None, "请给一个明确的人民币预算上限，例如「预算改成人均不超过450元」。"
    amount = Decimal(match[1]) * (10000 if match[2] in {"万元", "万"} else 1)
    if amount > 999999999:
        return None, "请检查新预算的金额和单位。"
    number = int(amount) if amount == amount.to_integral_value() else float(amount)
    label = "人均" if scope == "per_person" else "团体总额"
    return {"budget": f"{label}不超过{number}元", "budgetLimit": number, "budgetBasis": scope}, ""


def _city(clause):
    if _AMBIGUOUS.search(clause):
        return None, "请给出一个确定的新目的地城市，例如「改去包头」。"
    _, target = _action_tail(clause)
    if target == clause:
        target = _DEST.sub("", target)
    target = re.sub(r"^(?:去|到|前往|到达|为|是|:)\s*", "", target).strip(" 「」\"'。")
    target = re.sub(r"(?:吧|就好)$", "", target)
    if target in _UNKNOWN_CITY:
        return {"selectedDestination": None}, ""
    if not re.fullmatch(r"[\u4e00-\u9fff]{2,12}(?:市)?", target) or re.search(r"去|和|以及|或|再|预算|返校|日期|不变|不改|保留", target):
        return None, "请给出一个确定的新目的地城市，例如「改去包头」。"
    return {"selectedDestination": target}, ""


def _date(clause, current):
    if _AMBIGUOUS.search(clause):
        return None, "请给出一个确定的出发日期。"
    shifted = re.search(r"(提前|推迟|延后|往后)\s*(\d{1,2}|[一二两三四五六七八九十])\s*[天日]$", clause)
    if shifted:
        offset = int(shifted[2]) if shifted[2].isascii() else _SMALL_COUNTS[shifted[2]]
        if current.get("travelDateExact") and 1 <= offset <= 31:
            try:
                d = date.fromisoformat(current["travelDateExact"]) + timedelta(days=offset if shifted[1] != "提前" else -offset)
            except (ValueError, OverflowError):
                pass
            else:
                return {"travelDate": d.isoformat(), "travelDateExact": d.isoformat()}, ""
        return None, "当前行程没有可用于推算的精确日期，请给出新的年月日。"
    _, target = _action_tail(clause)
    if target == clause:
        target = _DATE.sub("", target)
    target = re.sub(r"^(?:在|于|为|是|:)\s*|(?:出发|启程|吧|就好)$", "", target.strip()).strip(" 「」\"'。")
    if match := _DATE_FORM.fullmatch(target):
        try:
            d = date(*(int(n) for n in match.groups())).isoformat()
        except ValueError:
            return None, "这个日期不存在，请给出有效的年月日。"
        return {"travelDate": d, "travelDateExact": d}, ""
    if _RELATIVE.fullmatch(target):
        return {"travelDate": target, "travelDateExact": None}, ""
    return None, "请给出新的出发日期，例如「出发日期改到2026年11月21日」。"


def _preview(state, changes):
    selection = state["selection"]
    current = selection["conditions"]
    cond = changes.get("conditions", {})
    lines = []
    if "selectedDestination" in changes:
        lines.append("目的地：" + (selection["selectedDestination"] or "待定") + " → " + (changes["selectedDestination"] or "待定"))
    if "travelDate" in cond:
        lines.append("出发日期：" + (current["travelDateExact"] or current["travelDate"] or "待定") + " → " + cond["travelDate"])
        if cond["travelDateExact"] is None:
            lines.append("具体年月日待核实；不会用相对日期核算班次。")
    if "budget" in cond:
        lines.append("预算：" + (current["budget"] or "待定") + " → " + cond["budget"])
    return "\n".join(lines)


def propose_update(state, text):
    """Parse explicit budget, destination and departure-date edits. Do not mutate state."""
    current = _trusted_state(state)
    selection = current["selection"]
    c = selection["conditions"]
    raw = _normalized(text)
    if not raw or raw.rstrip("。.!") in _PASS:
        return {"status": "no_change", "confirmation": None, "replyText": "已保留当前行程单。"}
    if len(raw) > 500:
        return {"status": "needs_clarification", "confirmation": None, "replyText": "请只写需要修改的预算、目的地或出发日期。"}
    changes, cond, errors = {}, {}, []
    for clause in _clauses(raw):
        if clause in _PASS or _UNCHANGED.fullmatch(clause):
            continue
        if _NEGATED_EDIT.search(clause):
            errors.append("当前没有修改条件。若要改，请写明确的新值；若保留，回复「无需修改」。")
            continue
        if _MONEY_LABEL.search(clause):
            values, error = _budget(clause, c["budgetBasis"])
            target = cond
        elif _DEST.match(clause) or re.match(r"^(?:我们|我)?(?:想|要)?(?:改去|改到|换去|换到)(?=[\u4e00-\u9fff])", clause) and not re.search(r"周|明天|后天|今天|星期|下月", clause):
            values, error = _city(clause)
            target = changes
        elif _DATE.match(clause) or re.match(r"^(?:改期|提前|推迟|延后|往后)|^(?:改到|改成|改为)(?=[\d本这下今明后])", clause):
            values, error = _date(clause, c)
            target = cond
        else:
            values, error = None, "请只写需要修改的预算、目的地或出发日期；其他已确认条件会保留。"
            target = {}
        if error:
            errors.append(error)
        elif any(key in target and target[key] != value for key, value in values.items()):
            errors.append("同一项给出了不同的新值，请确认最终采用哪一个。")
        else:
            target.update(values)
    if errors:
        return {"status": "needs_clarification", "confirmation": None, "replyText": "\n".join(dict.fromkeys(errors))}
    if "selectedDestination" in changes and (changes["selectedDestination"] or "").removesuffix("市") == (selection["selectedDestination"] or "").removesuffix("市"):
        changes.pop("selectedDestination")
    if "budget" in cond and all(cond[k] == c[k] for k in ("budgetLimit", "budgetBasis")):
        for key in _BUDGET_FIELDS:
            cond.pop(key, None)
    if "travelDate" in cond and ((cond["travelDateExact"] and cond["travelDateExact"] == c["travelDateExact"]) or
                                  (cond["travelDateExact"] is None and c["travelDateExact"] is None and cond["travelDate"] == c["travelDate"])):
        cond.pop("travelDate")
        cond.pop("travelDateExact")
    if cond:
        changes["conditions"] = cond
    if not changes:
        return {"status": "no_change", "confirmation": None, "replyText": "这份行程单已经是你指定的条件，无需重新规划。"}
    confirmation = {"tripId": current["tripId"], "revision": current["revision"], "changes": changes, "confirmed": False,
                    "token": _digest(current["tripId"], current["revision"], changes)}
    return {"status": "needs_confirmation", "confirmation": confirmation,
            "replyText": "准备修改这次行程：\n" + _preview(current, changes) + "\n其余条件保留。核对后回复「确认修改」。"}


def _previous_quote(state):
    """Reuse prior unit amounts and references; do not infer scope/coverage."""
    old = state["artifacts"].get("budget", {})
    items = []
    for row in old.get("rows", ()):
        if row.get("state") != "priced" or not (row.get("sourceUrl") or row.get("userQuoteReference")):
            continue
        if not all(row.get(k) for k in ("itemId", "category", "name", "basis", "unitMin", "unitMax")):
            continue
        items.append({k: row[k] for k in ("itemId", "category", "name", "basis", "sourceUrl", "userQuoteReference") if row.get(k)}
                     | {"minAmount": row["unitMin"], "maxAmount": row["unitMax"], "currency": "CNY"})
    return {"selectedDestination": old["selectedDestination"], "groupSize": old["groupSize"], "items": items} if items else None


def _outcome(status, state, reply, dispatch=None, result=None, roles=()):
    return {"status": status, "state": state, "dispatch": dispatch or {}, "result": result or {},
            "replyText": reply, "executedRoles": list(roles)}


async def continue_update(state, confirmation, *, confirmation_text=None, evidence=None, allow_test_evidence=False):
    """Commit the trusted preview once, then recompute only dependent roles."""
    current = _trusted_state(state)
    if not isinstance(confirmation, dict):
        return _outcome("needs_confirmation", current, "请先填写要修改的条件，再确认预览。")
    answer = _normalized(confirmation_text)
    if answer.rstrip("。.!") in _CANCEL:
        return _outcome("no_change", current, "已取消修改，原行程单保持不变。")
    approved = (answer in UPDATE_APPROVALS if confirmation_text is not None else confirmation.get("confirmed") is True)
    if not approved:
        return _outcome("needs_confirmation", current, "还没有修改行程单。核对预览后请回复「确认修改」。")
    try:
        trip = confirmation.get("tripId")
        revision = confirmation.get("revision")
        changes = confirmation.get("changes")
        token = confirmation.get("token")
        if trip != current["tripId"]:
            return _outcome("wrong_trip", current, "这份修改预览属于另一趟行程，请在当前行程重新填写。")
        if type(revision) is not int or revision != current["revision"]:
            return _outcome("revision_conflict", current, "行程单已更新，请重新确认本次修改。")
        if not isinstance(changes, dict) or not changes or not isinstance(token, str) or token != _digest(trip, revision, changes):
            return _outcome("invalid_confirmation", current, "修改预览与确认信息不一致，请重新填写。")
        before = current
        current = apply_confirmation(current, changes, expected_revision=revision)
    except (StateError, ValueError, TypeError) as exc:
        return _outcome(getattr(exc, "code", "invalid_confirmation"), current, str(exc))
    if current["revision"] == revision:
        return _outcome("no_change", current, "行程条件没有改变。")

    prefix = "已更新行程单：\n" + _preview(before, changes)
    conditions = changes.get("conditions", {})
    only_budget = set(changes) == {"conditions"} and bool(conditions) and set(conditions) <= _BUDGET_FIELDS
    evidence = dict(evidence) if isinstance(evidence, dict) else {}
    if not only_budget:
        follow = plan(current)
        hint = follow["message"] or (
            "请按新的城市或日期重新确认每天的研学场馆；人数、预算和其他已确认条件会沿用。"
            if follow["role"] == "03" else "接下来请选择新的目的地。" if follow["role"] == "02" else "请补齐下一步所需信息。"
        )
        return _outcome("needs_input", current, prefix + "\n\n" + hint, follow)

    reused_quote = None
    if not evidence.get("quoteJson"):
        reused_quote = _previous_quote(before)
        if reused_quote:
            evidence["quoteJson"] = reused_quote
    if "route" in current["artifacts"]:
        prefix += "\n已沿用确认过的场馆、交通结果和路线。"
    if reused_quote:
        prefix += "\n沿用已记录的报价明细，报价有效期和费用覆盖仍待核实。"
    roles, statuses = [], {}
    latest, follow = {}, {}
    for _ in _OUTPUT:
        follow = plan(current, evidence=evidence)
        role = follow["role"]
        if follow["status"] == "complete":
            break
        if follow["status"] != "ready" or role not in _OUTPUT or role in roles:
            hint = follow["message"] or ("请先确认每天的研学场馆。" if role == "03" else "请先完成当前步骤，之后可继续核算预算。")
            return _outcome("needs_input", current, prefix + "\n\n" + hint, follow, {"completedRoles": statuses}, roles)
        stage, field, answer_field = _OUTPUT[role]
        try:
            latest = await execute(role, follow["inputs"], allow_test_evidence=allow_test_evidence)
            if not latest.get(field):
                return _outcome("needs_input", current, prefix + "\n\n" + (latest.get(answer_field) or "这一步还缺少必要信息。"),
                                follow, {"completedRoles": statuses, **latest}, roles)
            current = record_artifact(current, stage, latest[field], expected_revision=current["revision"])
        except (StateError, ValueError, TypeError) as exc:
            return _outcome(getattr(exc, "code", "invalid_input"), current, prefix + "\n\n" + str(exc),
                            follow, {"completedRoles": statuses}, roles)
        roles.append(role)
        statuses[role] = latest.get("status", "")
        if role == "08":
            return _outcome("complete", current, prefix + "\n\n" + latest[answer_field],
                            result={"completedRoles": statuses, **latest}, roles=roles)
    return _outcome("complete", current, prefix, result={"completedRoles": statuses, **latest}, roles=roles)
