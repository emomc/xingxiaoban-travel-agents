"""Collect only stated trip facts, then enter the actual 01/02/03 node contracts."""

import json
import re
import unicodedata
from datetime import date
from urllib.parse import urlsplit

from 行程状态 import apply_confirmation, load_state
from 角色执行 import execute


INTAKE_DRAFT_SCHEMA = "trip-intake-draft-v1"
_CITY = r"[\u4e00-\u9fff·]{2,16}"
_NUM = r"(?:[0-9]{1,7}|[一二两三四五六七八九十]{1,3})"
_FULL_DATE = r"(?:20[0-9]{2})\s*(?:年|[-/.])\s*[0-9]{1,2}\s*(?:月|[-/.])\s*[0-9]{1,2}(?:日|号)?"
_REL_DATE = r"(?:(?:本|这(?:个)?|下(?:个)?|上(?:个)?)?周末|(?:本|这|下|上)?(?:星期|礼拜|周)[一二三四五六日天]|后天|明天|今天)"
_DURATION = re.compile(rf"(?<![第0-9一二两三四五六七八九十])({_NUM})\s*(?:天|日(?:游|行程))")
_RETURN = re.compile(rf"(?:(?:{_FULL_DATE}|{_REL_DATE}|第\s*{_NUM}\s*天)\s*)?(?:(?:上午|中午|下午|晚上|傍晚)\s*)?(?:[0-9]{{1,2}}\s*(?::\s*[0-9]{{2}}|点(?:半|[0-9]{{1,2}}分?)?))\s*(?:之前|以前|前)?\s*(?:必须|务必|要)?\s*(?:返校|到校|回校|返回学校)")
_NOT_INCLUDED = re.compile(r"(?:不(?:含|包含|包括|计入)\s*(?:来回|往返|交通)|(?:来回|往返|交通)(?:时间)?\s*(?:另计|另算|不计入|不算在内)|只算游玩)")
_INCLUDED = re.compile(r"(?:含|包含|包括|计入|算上)\s*(?:来回|往返)(?:交通(?:时间)?)?|(?:来回|往返)(?:交通(?:时间)?)?\s*(?:计入|包含在内|算在内)")
_UNDECIDED = re.compile(r"(?:目的地|去哪(?:儿|里)?|城市)(?:和研学方向|和方向)?(?:都|也)?\s*(?:还)?(?:没定|没想好|没确定|未定|未确认|未确定|待定|不确定)|研学方向和目的地都还没定|(?:帮|请).{0,12}(?:比较|推荐).{0,8}(?:城市|目的地)")
_BUDGET = re.compile(r"(?P<basis>人均|每人|团体总预算|团体总额|总预算|全团(?:总预算|总额)?|合计|预算)\s*(?:预算)?\s*(?:为|是|[:：]|控制在)?\s*(?P<lead>不超过|最多|上限(?:为)?|≤|<=)?\s*[￥¥]?\s*(?P<amount>[0-9]{1,9}(?:\.[0-9]{1,2})?)\s*元?\s*(?P<tail>以内|以下|封顶)?")
_DIGITS = dict(zip("一二三四五六七八九", range(1, 10)), 两=2)
_EMPTY = {"无", "还没定", "未定", "没想好", "不确定", "都还没定", "待定", "不知道", "没有偏好"}
_CITY_NONANSWERS = _EMPTY | {"自己填写", "随便", "都行", "附近", "周边", "当地", "这里", "本地", "综合比较"}
_INTAKE_FIELDS = ("departCity", "destination", "travelDate", "tripDays", "travelTimeIncluded")
_QUESTIONS = {"departCity": "你们从哪个城市出发？", "destination": "这次去哪个城市？还没定也可以直接说「目的地还没定」。",
              "travelDate": "你们打算哪天出发？", "tripDays": "这次计划安排几天？",
              "travelTimeIncluded": "这几天包含往返交通时间吗？请答「包含」或「不包含」。",
              "studyDirection": "这次研学最想探究什么？例如动手实践、草原生态、红色文化。还没想好可答「综合比较」。"}


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _object(value):
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and len(value) <= 200_000:
        try:
            parsed = json.loads(value)
        except (ValueError, RecursionError):
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def _count(value):
    if value.isdecimal():
        return int(value)
    if value in _DIGITS:
        return _DIGITS[value]
    if re.fullmatch(r"[一二两三四五六七八九]?十[一二三四五六七八九]?", value):
        left, _, right = value.partition("十")
        return _DIGITS.get(left, 1) * 10 + _DIGITS.get(right, 0)
    return None


def _single_count(rows):
    values = {_count(value) for value in rows} - {None, 0}
    return next(iter(values)) if len(values) == 1 else None


def _city(value):
    value = value.strip().strip("。！!？?，,；; ") if isinstance(value, str) else ""
    if (not re.fullmatch(_CITY, value) or value in _CITY_NONANSWERS or
            re.search(r"或者|还是|不想|没有|不知道|没定|都行|没选|没想|请帮|帮我|推荐|出发|博物馆|纪念馆|公园|场馆|研学基地|出发地|周边|附近", value)
            or re.fullmatch(r"[\u4e00-\u9fff·]{2,}[和与及或][\u4e00-\u9fff·]{2,}", value)):
        return ""
    return value


def _absolute(value):
    parts = re.findall(r"[0-9]+", value)
    try:
        return date(*map(int, parts)).isoformat()
    except (TypeError, ValueError):
        return None


def _labeled(raw, labels):
    for part in re.split(r"[\r\n，,。；;！？!?]", raw):
        match = re.fullmatch(rf"\s*(?:{labels})\s*(?:[:：]|是|为)\s*(.+?)\s*", part)
        if match:
            return match[1]
    return ""


def _facts(user_text, pending):
    raw = unicodedata.normalize("NFKC", user_text).strip()
    bare = raw.strip("。！!？?，,；; ")
    conditions = {}
    values = {"conditions": conditions}
    if not raw:
        return values

    cutoff = _labeled(raw, "返校截止|返校要求|最晚返校|返校时间")
    time = _RETURN.search(raw)
    if cutoff or time:
        conditions["returnBy"] = cutoff or time[0].strip()
    dates_area = raw.replace(cutoff, " ", 1) if cutoff else raw
    if time:
        dates_area = dates_area.replace(time[0], " ", 1)
    depart = _labeled(raw, "出发地|出发城市")
    if not depart:
        origin = re.search(rf"(?:从|自)\s*({_CITY}?)\s*(?:出发|(?=去|前往|到))", raw)
        depart = origin[1] if origin else (bare if pending == "departCity" else "")
        # Do not let the look-ahead above return a short prefix for a city followed by ordinary prose.
        origin = re.search(rf"(?:从|自)\s*({_CITY}?)\s*出发", raw)
        if origin:
            depart = origin[1]
    if cleaned := _city(depart):
        conditions["departCity"] = cleaned

    raw_date = _labeled(raw, "出发日期|出行日期|日期|出行时间")
    date_match = re.search(_FULL_DATE, dates_area)
    relative = re.search(_REL_DATE, dates_area)
    if raw_date:
        date_match = re.fullmatch(_FULL_DATE, raw_date)
        relative = re.fullmatch(_REL_DATE, raw_date)
    if date_match and (exact := _absolute(date_match[0])):
        conditions.update(travelDate=date_match[0], travelDateExact=exact)
    elif relative:
        conditions.update(travelDate=relative[0], travelDateExact=None)

    labeled_days = _labeled(raw, "天数|出行天数|活动天数")
    picked_days = _single_count(_DURATION.findall(labeled_days or dates_area))
    if picked_days is None and (labeled_days or pending == "tripDays"):
        pick = re.fullmatch(rf"({_NUM})(?:\s*[天日])?", labeled_days or bare)
        picked_days = _count(pick[1]) if pick else None
    if picked_days:
        conditions["tripDays"] = picked_days

    excluded = _NOT_INCLUDED.search(raw)
    included = _INCLUDED.search(_NOT_INCLUDED.sub(" ", raw))
    if bool(excluded) != bool(included):
        conditions["travelTimeIncluded"] = bool(included)
    elif pending == "travelTimeIncluded" or _labeled(raw, "往返是否计入|是否含往返"):
        answer = _labeled(raw, "往返是否计入|是否含往返") or bare
        if answer in {"包含", "含", "是", "算", "包括"}:
            conditions["travelTimeIncluded"] = True
        elif answer in {"不包含", "不含", "否", "不算", "不包括", "另计"}:
            conditions["travelTimeIncluded"] = False

    totals = re.findall(rf"(?:共计|一共|共|团队总人数(?:是|为|[:：])?|人数(?:是|为|[:：]))\s*({_NUM})\s*(?:位|名|人)?", raw)
    group = _single_count(totals or re.findall(rf"(?<![0-9])({_NUM})\s*(?:名\s*(?:师生|学生)|位\s*(?:师生|学生)|人(?!均))", raw))
    if group:
        conditions["groupSize"] = group
    companions = _labeled(raw, "同行人|同行人员|出行人员")
    if not companions:
        match = re.search(r"(?:名|位)\s*(师生|学生)(?=\W|$)|(?:由|是)\s*(师生)(?=一起|参加|出游|同行)", raw)
        if match:
            companions = match[1] or match[2]
    if companions and len(companions) <= 100:
        conditions["companions"] = companions

    budget_rows = list(_BUDGET.finditer(raw))
    if len({(b["basis"], b["amount"]) for b in budget_rows}) == 1:
        b = budget_rows[0]
        label = b["basis"]
        conditions["budget"] = b[0].strip()
        conditions["budgetBasis"] = "per_person" if label in {"人均", "每人"} else (None if label == "预算" else "group_total")
        conditions["budgetLimit"] = float(b["amount"]) if b["lead"] or b["tail"] else None

    school = _labeled(raw, "学校|校名|校名或地址|校门地址")
    if school and len(school) <= 100:
        conditions["schoolNameOrAddress"] = school
    stage = _labeled(raw, "学生学段|学段")
    if not stage:
        match = re.search(r"(?:小学|初中|高中|大学)(?=生|师生|学生)", raw)
        stage = match[0] if match else ""
    if stage:
        conditions["studentStage"] = stage
    mode = _labeled(raw, "交通方式|出行方式|交通偏好")
    if not mode:
        match = re.search(r"(?:打算|计划|希望|只想|准备|确定)(?:乘坐|坐|搭乘)?\s*(包车|大巴|高铁|动车|火车|自驾|飞机)", raw)
        if match:
            mode = match[1]
    if mode and len(mode) <= 60:
        conditions["transportMode"] = mode

    direction = _labeled(raw, "研学方向|研学主题|主题|方向")
    if not direction:
        match = re.search(r"(?:想|希望)?(?:重点|主要)(?:探究|了解|研究|体验|学习|做)\s*([^，,。；;！？!?\n]{2,35})", raw)
        direction = match[1] if match else ""
    if not direction and pending == "studyDirection" and len(bare) <= 45 and not conditions:
        if bare in {"随便", "没想好", "还没想好", "综合比较"}:
            direction = "综合比较"
        elif not re.search(r"目的地|去哪|城市|研学方向(?:还|没)|[?？]|^(?:想去|就去|选|就选|前往)", bare):
            direction = bare
    if (direction and len(direction) <= 100 and direction not in _EMPTY and not
            re.search(r"(?:没定|没想好|未定|待定|不知道)(?:$|，)", direction)):
        values["studyDirection"] = direction

    destination = _labeled(raw, "目的地城市|目的地|已选城市")
    if not destination:
        dest = re.search(rf"(?:决定去|打算去|计划去|想去|就去|要去|选择|就选|前往|去)\s*({_CITY}?)(?=(?:做|开展|组织)?(?:文化)?研学|玩|旅游|出游|旅行|参观|[0-9一二两三四五六七八九十]+\s*天|\s*[,，。；;！？!?\n]|$)", raw)
        if (dest and not re.search(r"(?:考虑|可能|备选|或者|还是|不想|不去|如果|是否).{0,8}$|不\s*$", raw[:dest.start()])
                and not re.match(r"\s*(?:[,，。；;]\s*)?(?:或者|或是|还是|也考虑|也可以|不一定)", raw[dest.end():])):
            destination = dest[1]
    if not destination and pending == "destination" and not conditions and "studyDirection" not in values:
        destination = re.sub(r"^(?:就去|就选|我选|我想去|想去|选|去)", "", bare)
    if _UNDECIDED.search(raw) or (pending == "destination" and (bare in _EMPTY or bare == "还没想好")):
        values["destinationUndecided"] = True
    elif (cleaned := _city(destination)):
        values["selectedDestination"] = cleaned
    return values


def _draft(raw, state):
    draft = _object(raw)
    if (draft.get("schemaVersion") != INTAKE_DRAFT_SCHEMA or draft.get("tripId") != state["tripId"]
            or draft.get("revision") != state["revision"]):
        return {}
    return draft


def _reply(status, role, state, reply, *, pending="", undecided=False, comparison=None, context=None, options=(), executed=()):
    draft = {"schemaVersion": INTAKE_DRAFT_SCHEMA, "tripId": state["tripId"], "revision": state["revision"],
             "pendingField": pending, "destinationUndecided": undecided}
    if comparison and context:
        draft.update(comparisonJson=comparison, requirementsContextJson=context)
    return {"status": status, "nextRole": role, "state": state, "replyText": reply,
            "intakeDraftJson": _json(draft), "comparisonJson": comparison or "", "cityOptions": list(options),
            "executedRoles": list(dict.fromkeys(role for role, _ in executed)),
            "executedSteps": [{"role": role, "step": step} for role, step in executed]}


def _missing(requirements):
    for field in _INTAKE_FIELDS:
        if field == "destination" and requirements.get("destinationIntent") not in ("confirmed", "undecided"):
            return field
        if field == "travelDate" and not (requirements.get("travelDate") or requirements.get("travelDateExact")):
            return field
        if field not in {"destination", "travelDate"} and requirements.get(field) is None:
            return field
    return ""


def _source(value, *, allow_test):
    if not isinstance(value, str) or len(value) > 2000 or re.search(r"[\s<>()\[\]`\\]", value):
        return ""
    try:
        link = urlsplit(value)
        host = (link.hostname or "").lower().rstrip(".")
    except ValueError:
        return ""
    if link.scheme != "https" or not host or link.username or link.password:
        return ""
    if not allow_test and (host in {"example.com", "example.org", "example.net", "localhost"}
                           or host.endswith((".test", ".example", ".invalid", ".localhost"))):
        return ""
    return value


def _batches(evidence, *, allow_test):
    # Bind this only to already checked plugin/reference output, not to model suggestions or chat text.
    evidence = _object(evidence)
    if evidence.get("verified") is not True:
        return {}, {}, {}
    sources = {}

    def valid(value):
        rows = value.get("candidates") if isinstance(value, dict) else value
        found = []
        for row in rows[:12] if isinstance(rows, list) else ():
            if not isinstance(row, dict) or not (city := _city(row.get("city"))):
                continue
            angle = row.get("studyAngle")
            if (isinstance(angle, str) and 2 <= len(angle.strip()) <= 80 and
                    not re.search(r"\d\s*(?:元|分钟|小时)|保证|已预约|承诺", angle) and
                    (link := _source(row.get("sourceUrl"), allow_test=allow_test))):
                found.append({"city": city, "studyAngle": angle.strip()})
                sources.setdefault(city.removesuffix("市"), link)
        return {"candidates": found} if found else {}

    return valid(evidence.get("themeCandidates", evidence.get("candidates"))), valid(evidence.get("logisticsCandidates")), sources


def _pick_candidate(text, comparison):
    text = re.sub(r"^(?:就选|选择|我选|选)", "", unicodedata.normalize("NFKC", text.strip()).strip("。！! "))
    if re.fullmatch(r"(?:第)?[1-3](?:个|号)?", text):
        return text
    rows = _object(comparison).get("candidates")
    if not isinstance(rows, list):
        return ""
    return text if any(isinstance(row, dict) and isinstance(row.get("city"), str) and
                       text.removesuffix("市") == row["city"].removesuffix("市") for row in rows) else ""


async def resume_intake(state, user_text, *, previous_draft=None, candidate_evidence=None, allow_test_evidence=False):
    """Update from user-stated facts and use 01/02 validation; candidate provenance is a trusted input."""
    state = load_state(state)
    if not isinstance(user_text, str) or len(user_text) > 7000:
        return _reply("needs_input", "01", state, "请简要说一下这次的出发城市、日期、天数和想去的地点。")
    old_draft = _draft(previous_draft, state)
    pending = old_draft.get("pendingField")
    prior_undecided = old_draft.get("destinationUndecided") is True
    patch = _facts(user_text, pending)
    undecided = patch.pop("destinationUndecided", prior_undecided)
    chosen_from_candidates = False
    executed = []

    async def step(role, name, **inputs):
        result = await execute(role, {"step": name, **inputs}, allow_test_evidence=allow_test_evidence)
        executed.append((role, name))
        return result

    def finish(status, role, message, **extra):
        return _reply(status, role, state, message, executed=executed, **extra)

    comparison = old_draft.get("comparisonJson")
    context = old_draft.get("requirementsContextJson")
    current_city = state["selection"]["selectedDestination"]
    if pending == "destination" and comparison and context and user_text.strip() == "自己填写":
        return finish("needs_input", "02", "你想去哪个城市？直接写一个城市名就好。",
                      pending="destination", undecided=True, comparison=comparison, context=context)
    if pending == "destination" and comparison and context and (choice := _pick_candidate(user_text, comparison)):
        selected = await step("02", "choose", comparisonJson=comparison, USER_INTERRUPTER_INPUT=choice)
        if selected.get("selectedDestination"):
            handoff = await step("02", "handoff", selectionJson=selected["selectionJson"], requirementsContextJson=context)
            if handoff.get("handoffStatus") == "ready":
                patch["selectedDestination"] = selected["selectedDestination"]
                chosen_from_candidates = True
    if patch.get("selectedDestination"):
        undecided = False
    elif undecided and current_city and _UNDECIDED.search(user_text):
        if re.search(r"(?:原先|先前|刚才|之前)?(?:目的地|城市).{0,8}(?:取消|改成待定|重新选|还没定)", user_text):
            patch["selectedDestination"] = None
        else:
            undecided = False
    if patch["conditions"] or set(patch) - {"conditions"}:
        state = apply_confirmation(state, patch, expected_revision=state["revision"])
    if chosen_from_candidates:
        state = load_state({**state, "selection": {**state["selection"], "selectionSource": "candidate"}})

    sel = state["selection"]
    city, direction = sel["selectedDestination"], sel["studyDirection"]
    intent = "confirmed" if city else "undecided" if undecided else None
    facts = {**sel["conditions"], "destination": city, "destinationIntent": intent, "studyDirection": direction}
    requirements = await step("01", "analyze", rawRequirements=facts)
    req = _object(requirements.get("requirementsJson"))
    if field := _missing(req or facts):
        return finish("needs_input", "01", _QUESTIONS[field], pending=field, undecided=undecided)

    if city:
        if not direction or direction == "综合比较":
            return finish("needs_input", "03", f"已记录目的地：{city}。{_QUESTIONS['studyDirection']}", pending="studyDirection")
        spots = await step("03", "intake", selectionJson=sel)
        if spots.get("requirementStatus") != "ready":
            return finish("needs_input", "03", spots.get("questionText") or "请补齐景点筛选条件。")
        return finish("ready", "03", f"已记录：去{city}，研学方向为{direction}。可以开始挑选每天的场馆。")

    bridge = await step("02", "intake", requirementsJson=requirements["requirementsJson"])
    if bridge.get("bridgeStatus") != "ready":
        return finish("needs_input", "02", bridge.get("bridgeQuestion") or "请补齐城市比选条件。", undecided=True)
    if not direction:
        return finish("needs_input", "02", _QUESTIONS["studyDirection"], pending="studyDirection", undecided=True)
    theme, logistics, sources = _batches(candidate_evidence, allow_test=allow_test_evidence)
    if not (theme or logistics):
        if comparison and context and old_draft.get("revision") == state["revision"]:
            candidates = _object(comparison).get("candidates") or []
            if len(candidates) in (2, 3):
                options = [{"text": row["city"]} for row in candidates if isinstance(row, dict) and isinstance(row.get("city"), str)]
                options.append({"text": "自己填写"})
                return finish("choose_city", "02", "请回复候选的序号、城市名，或直接写一个其他城市。",
                              pending="destination", undecided=True, comparison=comparison, context=context, options=options)
        return finish("needs_input", "02", "出行条件和研学方向已保留。目前没有可核实的候选资料；你可以直接告诉我想去的城市。",
                      pending="destination", undecided=True)
    fields = {key: bridge[key] for key in ("departCity", "travelDate", "tripDays", "travelTimeIncluded", "groupSize", "budget", "returnBy", "preference")}
    compared = await step("02", "compare", **fields, studyDirection=direction,
                          themeCandidates=theme, logisticsCandidates=logistics)
    if compared.get("status") != "ready":
        return finish("needs_input", "02", (compared.get("comparisonText") or "候选资料不足。") + "\n你也可以直接告诉我想去的城市。",
                      pending="destination", undecided=True)
    candidates = _object(compared["comparisonJson"]).get("candidates", [])
    links = [f"[{row['city']}资料]({link})" for row in candidates if (link := sources.get(row["city"].removesuffix("市")))]
    source_note = "\n参考：" + "、".join(links) if links else ""
    return finish("choose_city", "02", compared["comparisonText"] + source_note + "\n请回复序号、城市名，或直接写其他城市。",
                  pending="destination", undecided=True, comparison=compared["comparisonJson"],
                  context=bridge["requirementsContextJson"], options=compared.get("cityOptions", []))
