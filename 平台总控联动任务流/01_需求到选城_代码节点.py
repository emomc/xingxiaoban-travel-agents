"""01–02 总控节点。复用需求校验、需求承接、候选合并、确认城市和交接补全。"""

import json
import re


def _requirements_module():
    import json
    import re
    from datetime import date


    TEXT_FIELDS = (
        "departCity", "destination", "travelDate", "travelDateExact",
        "companions", "budget", "tripType", "transportMode", "returnBy",
        "studyDirection", "studentStage",
    )
    CONDITION_FIELDS = (
        "departCity", "travelDate", "travelDateExact", "tripDays",
        "travelTimeIncluded", "companions", "groupSize", "studentStage",
        "budget", "budgetLimit", "budgetBasis", "preference", "tripType",
        "transportMode", "returnBy", "hardConstraints",
    )
    UNDECIDED = {
        "未定", "还没定", "还未确定", "没有确定", "没想好", "待定", "目的地未定",
        "目的地还没定", "目的地还没确定", "目的地没想好", "请帮我比较几个城市",
    }


    def get_param(args, name):
        params = getattr(args, "params", args)
        if isinstance(params, dict) and "params" in params:
            params = params["params"]
        return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


    def as_object(value):
        for _ in range(3):
            if isinstance(value, str):
                cleaned = value.strip()
                fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", cleaned, re.I | re.S)
                value = json.loads(fenced.group(1) if fenced else cleaned)
            if isinstance(value, dict):
                if set(value) == {"requirementsJson"}:
                    value = value["requirementsJson"]
                    continue
                keys = set(TEXT_FIELDS) | {
                    "tripDays", "groupSize", "travelTimeIncluded", "destinationIntent",
                    "budgetLimit", "budgetBasis", "preference", "hardConstraints",
                }
                return value if keys.intersection(value) else None
            return None
        return None


    def clean_text(value):
        if not isinstance(value, str):
            return None
        value = value.strip()
        return value if value and value.lower() not in {"null", "none", "undefined"} else None


    def positive_int(value, unit):
        if type(value) is int:
            return value if value > 0 else None
        if isinstance(value, str):
            match = re.fullmatch(r"([0-9]{1,7})\s*" + unit + r"?", value.strip())
            if match and int(match.group(1)) > 0:
                return int(match.group(1))
        return None


    def inclusion(value):
        if type(value) is bool:
            return value
        value = clean_text(value)
        if value is None:
            return None
        value = value.lower().strip("。！？.!?")
        if value in {
            "false", "否", "不包含", "不含", "不包括", "不含往返", "不含往返交通",
            "不含往返交通时间", "不包含往返", "不包含往返交通", "不包含往返交通时间",
            "往返另计", "交通另算", "往返另算", "只算游玩",
        }:
            return False
        if value in {
            "true", "是", "包含", "含", "包括", "含往返", "含往返交通",
            "含往返交通时间", "包含往返", "包含往返交通", "包含往返交通时间",
            "往返算在内",
        }:
            return True
        return None


    def string_list(value):
        if isinstance(value, str):
            value = [value]
        if not isinstance(value, list):
            return []
        return list(dict.fromkeys(v for item in value if (v := clean_text(item))))


    def valid_exact(value):
        if not value or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            return None
        try:
            date.fromisoformat(value)
        except ValueError:
            return None
        return value


    def positive_number(value):
        if type(value) is int:
            return value if value >= 0 else None
        if type(value) is float:
            return value if 0 <= value < float("inf") else None
        if isinstance(value, str) and re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,2})?", value.strip()):
            value = value.strip()
            return float(value) if "." in value else int(value)
        return None


    def serialize(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


    def failure():
        return {
            "status": "invalid_output",
            "requirementsJson": "",
            "replyText": "这次没能整理好出行条件，请再发一次你的出行需求。",
            "nextStage": "",
            "selectionJson": "",
        }


    async def run_module(args):
        try:
            raw = as_object(get_param(args, "rawRequirements"))
        except (TypeError, ValueError, RecursionError):
            return failure()
        if raw is None:
            return failure()

        req = {name: clean_text(raw.get(name)) for name in TEXT_FIELDS}
        req["travelDateExact"] = valid_exact(req["travelDateExact"])
        req["tripDays"] = positive_int(raw.get("tripDays"), "天")
        req["groupSize"] = positive_int(raw.get("groupSize"), "人")
        req["travelTimeIncluded"] = inclusion(raw.get("travelTimeIncluded"))
        if req["travelTimeIncluded"] is None:
            req["travelTimeIncluded"] = inclusion(get_param(args, "travelTimeReply"))
        req["budgetLimit"] = positive_number(raw.get("budgetLimit")) if req["budget"] else None
        basis = raw.get("budgetBasis")
        req["budgetBasis"] = basis if req["budget"] and basis in ("per_person", "group_total") else None
        req["preference"] = string_list(raw.get("preference"))
        req["hardConstraints"] = string_list(raw.get("hardConstraints"))
        req["handoff"] = None

        destination = (req["destination"] or "").strip("。！？.!?")
        if raw.get("destinationIntent") == "undecided" or destination in UNDECIDED:
            req["destination"] = None
            req["destinationIntent"] = "undecided"
        elif destination:
            req["destination"] = destination
            req["destinationIntent"] = "confirmed"
        else:
            req["destinationIntent"] = None

        questions = []
        if not req["departCity"]:
            questions.append("你从哪里出发？")
        if req["destinationIntent"] is None:
            questions.append("想去哪个城市？如果还没定，也可以告诉我。")
        if not (req["travelDate"] or req["travelDateExact"]):
            questions.append("打算什么时候出发？")
        if req["tripDays"] is None:
            questions.append("这次计划几天？")
        elif req["travelTimeIncluded"] is None:
            questions.append(f"你说的 {req['tripDays']} 天包含往返交通时间吗？")
        req["questions"] = questions[:2]
        req["nextStage"] = ""
        selection = ""

        if questions:
            req["status"] = "needs_clarification"
            reply = "\n".join(req["questions"])
        else:
            req["status"] = "ready"
            when = req["travelDate"] or req["travelDateExact"]
            days = req["tripDays"]
            from_city = req["departCity"]
            travel_window = (
                f"全程 {days} 天，含往返交通"
                if req["travelTimeIncluded"]
                else f"游玩 {days} 天，往返交通另计"
            )
            if req["destinationIntent"] == "undecided":
                req["nextStage"] = "destination_comparison"
                reply = f"已整理：{when}从{from_city}出发，{travel_window}。目的地还没定，可以开始比较候选城市。"
            else:
                req["nextStage"] = "attraction_selection"
                destination = req["destination"]
                reply = f"已整理：{when}从{from_city}出发去{destination}，{travel_window}。可以开始筛选当地的研学点。"
                selection = serialize({
                    "status": "selected",
                    "selectedDestination": destination,
                    "studyDirection": req["studyDirection"],
                    "selectionSource": "requirements",
                    "conditions": {name: req[name] for name in CONDITION_FIELDS},
                })
            if req["budget"]:
                reply += f"\n预算：{req['budget'].rstrip('。')}。"
            if req["returnBy"]:
                reply += f"\n返校要求：{req['returnBy'].rstrip('。')}。"

        return {
            "status": req["status"],
            "requirementsJson": serialize(req),
            "replyText": reply,
            "nextStage": req["nextStage"],
            "selectionJson": selection,
        }
    return run_module

_requirements = _requirements_module()


def _intake_module():
    import json
    import re
    from datetime import date
    from unicodedata import normalize


    FIELDS = (
        "departCity", "travelDate", "tripDays", "travelTimeIncluded",
        "groupSize", "budget", "returnBy", "preference",
    )
    EMPTY = {"", "null", "undefined", "none", "待定", "未提供", "未提及", "不确定"}
    NUMBERS = dict(zip("零一二三四五六七八九", range(10)), 两=2, 〇=0)


    def get_param(args, name):
        params = getattr(args, "params", args)
        if isinstance(params, dict):
            params = params.get("params", params)

        def read(key):
            return params.get(key) if isinstance(params, dict) else getattr(params, key, None)

        value = read(name)
        return read("@" + name) if value is None or value == "" else value


    def text(value):
        if not isinstance(value, str):
            return ""
        value = " ".join(value.split())
        return "" if value.casefold() in EMPTY else value


    def parse_requirements(raw):
        for _ in range(5):
            if isinstance(raw, str):
                try:
                    raw = json.loads(raw)
                except (TypeError, ValueError):
                    return {}
            elif isinstance(raw, dict):
                if "requirementsJson" not in raw:
                    return raw if raw.get("status") != "invalid_output" else {}
                raw = raw["requirementsJson"]
            else:
                return {}
        return {}


    def count(value, unit):
        if type(value) is int:
            return value if 0 < value <= 999999 else None
        token = normalize("NFKC", text(value))
        token = re.sub(r"\s+", "", token)
        token = re.sub(unit + r"$", "", token)
        if re.fullmatch(r"[0-9]{1,6}", token):
            result = int(token)
        elif token in NUMBERS:
            result = NUMBERS[token]
        elif re.fullmatch(r"[一二两三四五六七八九]?十[一二三四五六七八九]?", token):
            tens, _, ones = token.partition("十")
            result = NUMBERS.get(tens, 1) * 10 + NUMBERS.get(ones, 0)
        else:
            return None
        return result or None


    def included(value):
        if type(value) is bool:
            return value
        token = re.sub(r"\s+", "", text(value).casefold()).rstrip("。！!，,")
        if token in {"true", "包含", "含", "计入", "包括", "含往返", "包含往返", "包含往返交通", "往返计入"}:
            return True
        if token in {"false", "不包含", "不含", "不计入", "不包括", "不含往返", "不包含往返", "不包含往返交通", "往返另计", "只算游玩"}:
            return False
        return None


    def list_text(value):
        if isinstance(value, list):
            return list(dict.fromkeys(part for item in value if (part := text(item))))
        return [part] if (part := text(value)) else []


    def exact_date(value):
        value = normalize("NFKC", text(value))
        match = re.fullmatch(r"(\d{4})(?:-|年)(\d{1,2})(?:-|月)(\d{1,2})(?:日|号)?", value)
        if not match:
            return ""
        try:
            return date(*(int(part) for part in match.groups())).isoformat()
        except ValueError:
            return ""


    async def run_module(args):
        upstream = parse_requirements(get_param(args, "requirementsJson"))

        def choose(name, convert=text):
            first = convert(upstream.get(name))
            return first if first is not None and first != "" else convert(get_param(args, name))

        upstream_date = text(upstream.get("travelDate"))
        upstream_exact = exact_date(upstream.get("travelDateExact"))
        travel_date = upstream_date or upstream_exact or text(get_param(args, "travelDate"))
        trip_days = choose("tripDays", lambda value: count(value, r"(?:天|日)"))
        group_size = choose("groupSize", lambda value: count(value, r"(?:名师生|位师生|名|人|位)"))
        travel_included = choose("travelTimeIncluded", included)

        preferences = list_text(upstream.get("preference")) or list_text(get_param(args, "preference"))
        hard_constraints = list_text(upstream.get("hardConstraints"))
        transport_mode = text(upstream.get("transportMode"))
        additional_preferences = [*preferences, *hard_constraints]
        if transport_mode:
            additional_preferences.append("出行方式要求：" + transport_mode)

        conditions = {
            "departCity": choose("departCity"),
            "travelDate": travel_date,
            "tripDays": str(trip_days) if trip_days is not None else "",
            "travelTimeIncluded": "包含" if travel_included is True else "不包含" if travel_included is False else "",
            "groupSize": str(group_size) if group_size is not None else "",
            "budget": choose("budget"),
            "returnBy": choose("returnBy"),
            "preference": "；".join(dict.fromkeys(additional_preferences)),
        }
        extras = {}
        day = upstream_exact or exact_date(travel_date)
        if day:
            extras["travelDateExact"] = day
        if travel_included is not None:
            extras["travelTimeIncluded"] = travel_included
        for name in ("studentStage", "companions", "tripType", "transportMode"):
            value = text(upstream.get(name))
            if value:
                extras[name] = value
        if hard_constraints:
            extras["hardConstraints"] = hard_constraints
        if text(upstream.get("budget")):
            limit = upstream.get("budgetLimit")
            basis = text(upstream.get("budgetBasis"))
            if type(limit) in (int, float) and 0 <= limit < float("inf"):
                extras["budgetLimit"] = limit
            if basis in {"per_person", "group_total"}:
                extras["budgetBasis"] = basis

        questions = []
        if not conditions["departCity"]:
            questions.append("你们从哪个城市出发？")
        if not conditions["tripDays"]:
            questions.append("这次计划去几天？")
        context = {
            "schemaVersion": "destination-intake-v1",
            "modelConditions": conditions,
            "handoffExtras": extras,
        }
        return {
            **{name: conditions[name] for name in FIELDS},
            "requirementsContextJson": json.dumps(context, ensure_ascii=False),
            "bridgeStatus": "missing_conditions" if questions else "ready",
            "bridgeQuestion": "\n".join(questions),
        }
    return run_module

_intake = _intake_module()


def _compare_module():
    import json
    import re


    MERGE_VERSION = "merge-v8"
    DIRECTIONS = {"历史与民族文化", "红色教育", "工业文明", "生态与地域文化", "综合比较"}
    CONDITION_FIELDS = (
        "departCity", "travelDate", "tripDays", "travelTimeIncluded",
        "groupSize", "budget", "returnBy", "preference",
    )


    def get_param(args, name, fallback=None):
        params = getattr(args, "params", args)
        if isinstance(params, dict):
            params = params.get("params", params)

        def read(key):
            return params.get(key) if isinstance(params, dict) else getattr(params, key, None)

        value = read(name)
        if fallback is not None and (value is None or value == ""):
            return read(fallback)
        return value


    def as_text(value):
        if isinstance(value, str):
            value = " ".join(value.split())
            return "" if value in {"null", "undefined"} else value
        return str(value) if type(value) is int else ""


    def city_key(value):
        value = re.sub(r"\s+", "", value)
        return value[:-1] if value.endswith("市") else value


    def valid_direction(direction):
        if direction in DIRECTIONS:
            return True
        category, separator, focus = direction.partition("｜")
        return bool(separator and category in DIRECTIONS - {"综合比较"} and re.fullmatch(r"[\u4e00-\u9fff、·]{2,16}", focus))


    def chosen_topic(value):
        topic = as_text(value) if isinstance(value, str) else ""
        return topic if topic != "自己填写" and any(char.isalnum() for char in topic) else ""


    def read_batch(raw):
        # Allow the model's text output, including an optional JSON code fence.
        for _ in range(2):
            if not isinstance(raw, str):
                break
            raw = raw.strip()
            fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", raw, flags=re.S | re.I)
            try:
                raw = json.loads(fenced.group(1) if fenced else raw)
            except (ValueError, TypeError):
                return []
        items = raw.get("candidates") if isinstance(raw, dict) else None
        if not isinstance(items, list):
            return []

        valid = []
        seen = set()
        for item in items[:6]:
            if not isinstance(item, dict):
                continue
            city = as_text(item.get("city"))
            angle = as_text(item.get("studyAngle"))
            key = city_key(city)
            if not re.fullmatch(r"[\u4e00-\u9fff·]{2,20}", city) or not angle or key in seen or key in {"自己填写", "暂不选"}:
                continue
            if re.search(r"[0-9０-９]|小时|公里|人均|免费|准时返校", angle):
                continue
            seen.add(key)
            valid.append((key, city, angle[:65]))
            if len(valid) == 3:
                break
        return valid


    def display(value):
        return as_text(value).translate(str.maketrans("|<>[]`*", "｜＜＞［］｀＊"))


    def duration_summary(conditions):
        days = conditions["tripDays"]
        if days.isdigit():
            days += "天"
        included = conditions["travelTimeIncluded"]
        if included is True or as_text(included).lower() in {"包含", "含往返", "true"}:
            return days + "（含往返）"
        if included is False or as_text(included).lower() in {"不包含", "不含往返", "false"}:
            return days + "（往返另计）"
        return days + "（往返是否计入待确认）"


    def result(status, conditions, direction, candidates, reply, direction_inputs=None):
        data = {
            "mergeVersion": MERGE_VERSION,
            "status": status,
            "studyDirection": direction,
            "conditions": conditions,
            "candidates": candidates,
        }
        if direction_inputs is not None:
            data["directionInputs"] = direction_inputs
        city_options = []
        if status == "ready":
            city_options = [{"text": row["city"]} for row in candidates] + [{"text": "自己填写"}]
        return {
            "status": status,
            "comparisonJson": json.dumps(data, ensure_ascii=False),
            "comparisonText": reply,
            "cityOptions": city_options,
        }


    async def run_module(args):
        conditions = {name: as_text(get_param(args, name)) for name in CONDITION_FIELDS}
        inclusion = get_param(args, "travelTimeIncluded")
        if isinstance(inclusion, bool):
            conditions["travelTimeIncluded"] = inclusion
        raw_direction = get_param(args, "studyDirection")
        raw_platform_direction = get_param(args, "USER_INTERRUPTER_INPUT")
        direction = chosen_topic(raw_direction)
        platform_direction = as_text(raw_platform_direction)
        if not direction and valid_direction(platform_direction):
            direction = platform_direction

        if not conditions["departCity"] or not conditions["tripDays"]:
            return result("missing_conditions", conditions, direction, [], "请补充出发城市和计划出行天数，再开始比选。")
        if not direction:
            inputs = {}
            for name, value in (("studyDirection", raw_direction), ("USER_INTERRUPTER_INPUT", raw_platform_direction)):
                if isinstance(value, str):
                    inputs[name] = "text" if as_text(value) else "empty"
                else:
                    inputs[name] = "missing" if value is None else type(value).__name__
            return result("missing_direction", conditions, direction, [], "这轮没有收到研学方向。请重新选择，或点「自己填写」后输入主题。", inputs)

        pool = {}
        sources = (
            ("themeCandidates", "finalContent", "研学价值优先"),
            ("logisticsCandidates", "finalContent_1", "组织便利优先"),
        )
        for input_name, platform_name, label in sources:
            raw = get_param(args, input_name, platform_name)
            for rank, (key, city, angle) in enumerate(read_batch(raw)):
                row = pool.setdefault(key, {"city": city, "angles": [], "sources": [], "points": 0})
                if city.endswith("市"):
                    row["city"] = city
                if angle not in row["angles"]:
                    row["angles"].append(angle)
                row["sources"].append(label)
                row["points"] += 3 - rank

        candidates = sorted(pool.values(), key=lambda row: (-row["points"], -len(row["sources"])))[:3]
        if not candidates:
            return result("insufficient", conditions, direction, [], "这次没有得到可比较的候选城市，请重试一次，或补充你愿意考虑的出行范围。")

        headline = [display(conditions["departCity"]) + "出发"]
        if conditions["travelDate"]:
            headline.append(display(conditions["travelDate"]))
        headline.append(display(duration_summary(conditions)))
        if conditions["groupSize"]:
            size = conditions["groupSize"]
            headline.append(display(size) + ("人" if size.isdigit() else ""))
        lines = ["研学目的地初筛", " · ".join(headline)]
        limits = [label + "：" + display(conditions[name])
                  for name, label in (("budget", "预算"), ("returnBy", "返校")) if conditions[name]]
        if limits:
            lines.append(" · ".join(limits))
        label = direction.split("｜", 1)[-1] if valid_direction(direction) else direction
        lines.append("研学方向：" + display(label))
        if conditions["preference"]:
            lines.append("其他要求：" + display(conditions["preference"]))
        for idx, row in enumerate(candidates, 1):
            is_local = city_key(row["city"]) == city_key(conditions["departCity"])
            angle = display(row["angles"][0]).rstrip("。；;！!")
            location = "同城" if is_local else "跨城"
            lines.extend(["", f"{idx}）{row['city']} · {location}", angle + "。"])
        lines.extend(["", "往返交通、团体费用和预约仍待核实。"])
        if len(candidates) < 2:
            lines.append("目前只有一座候选城市。可以补充可接受的出行范围，再比较一次。")
            return result("insufficient", conditions, direction, candidates, "\n".join(lines))

        return result("ready", conditions, direction, candidates, "\n".join(lines))
    return run_module

_compare = _compare_module()


def _select_module():
    import json
    import re


    MANUAL = "自己填写"
    NO_CITY = {"暂不选", "先不选", "还没想好"}


    def get_param(args, name):
        params = getattr(args, "params", args)
        if isinstance(params, dict):
            params = params.get("params", params)
        return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


    def city_key(text):
        text = text.strip()
        return text[:-1] if text.endswith("市") else text


    def clean_choice(value):
        return re.sub(r"\s+", "", value).strip("。！!，,.？?「」“”") if isinstance(value, str) else ""


    def manual_city(answer):
        value = re.sub(r"^(?:我们|我)?(?:想去|想选|计划去|打算去|就去|就选|选择|去|选)", "", answer, count=1)
        value = re.sub(r"(?:吧|就好)$", "", value, count=1)
        if value in NO_CITY | {MANUAL, "其他", "随便", "哪里都行", "不知道", "不确定", "都可以", "无所谓"}:
            return ""
        if re.search(r"或者|或是|还是|都行|预算|城市名|出发|帮我|[\u4e00-\u9fff]{2}[和与及或][\u4e00-\u9fff]{2}", value):
            return ""
        # Treat the supplied name as the user's choice; transport and access are still unverified.
        return value if re.fullmatch(r"[\u4e00-\u9fff]{2,12}", value) else ""


    async def run_module(args):
        raw = get_param(args, "comparisonJson")
        try:
            data = json.loads(raw) if isinstance(raw, str) else raw
        except (TypeError, ValueError):
            data = None
        if not isinstance(data, dict):
            data = {}

        rows = data.get("candidates")
        cities = [row["city"] for row in rows if isinstance(row, dict) and isinstance(row.get("city"), str)] if isinstance(rows, list) else []
        option = clean_choice(get_param(args, "USER_INTERRUPTER_INPUT"))
        answer = clean_choice(get_param(args, "userChoice")) or option
        manual = option == MANUAL
        selected = ""
        selection_source = None

        if data.get("status") != "ready" or not 2 <= len(cities) <= 3:
            status = "invalid_selection"
            reply = "这次没有得到可供选择的城市，请重新开始比选。"
        elif manual:
            value = manual_city(answer)
            if value:
                selected = next((city for city in cities if city_key(city) == city_key(value)), value)
            status = "selected" if selected else "invalid_selection"
            reply = "还没有确认城市。请重新发起比选，点「自己填写」后输入一个城市名。"
        else:
            value = re.sub(r"^(?:我想选|我选择|我选|就选|选择|选)", "", answer, count=1)
            index = re.fullmatch(r"(?:第)?([1-3１-３])(?:个|号)?", value)
            if index:
                number = int(index.group(1))
                if number <= len(cities):
                    selected = cities[number - 1]
            elif value:
                selected = next((city for city in cities if city_key(city) == city_key(value)), "")

            status = "selected" if selected else "invalid_selection"
            reply = "这轮还没有确认城市。请重新发起比选，点选一座候选城市或点「自己填写」。"

        if selected:
            selection_source = "manual" if manual else "candidate"
            direction = data.get("studyDirection")
            direction = direction.translate(str.maketrans("*`<>", "＊｀＜＞")) if isinstance(direction, str) else ""
            direction_text = f"，研学方向：{direction}" if direction else ""
            action = "已记录你填写的目的地" if manual else "已选定目的地"
            reply = f"{action}：{selected}{direction_text}。下一步可筛选这座城市的研学场馆；交通、费用和团体接待仍待核实。"

        selection = {
            "status": status,
            "selectedDestination": selected or None,
            "selectionSource": selection_source,
            "studyDirection": data.get("studyDirection"),
            "conditions": data.get("conditions", {}),
        }
        return {
            "selectedDestination": selected,
            "selectionJson": json.dumps(selection, ensure_ascii=False),
            "replyText": reply,
        }
    return run_module

_select = _select_module()


def _complete_module():
    import json


    FIELDS = (
        "departCity", "travelDate", "tripDays", "travelTimeIncluded",
        "groupSize", "budget", "returnBy", "preference",
    )
    EXTRAS = {
        "travelDateExact", "travelTimeIncluded", "studentStage", "companions",
        "tripType", "transportMode", "hardConstraints", "budgetLimit", "budgetBasis",
    }


    def get_param(args, name):
        params = getattr(args, "params", args)
        if isinstance(params, dict):
            params = params.get("params", params)
        return params.get(name) if isinstance(params, dict) else getattr(params, name, None)


    def parse_object(raw, wrapper):
        for _ in range(4):
            if isinstance(raw, str):
                try:
                    raw = json.loads(raw)
                except (TypeError, ValueError):
                    return {}
            elif isinstance(raw, dict):
                if wrapper not in raw:
                    return raw
                raw = raw[wrapper]
            else:
                return {}
        return {}


    def model_text(value):
        if type(value) is bool:
            return "包含" if value else "不包含"
        if type(value) is int:
            return str(value)
        return " ".join(value.split()) if isinstance(value, str) else ""


    def failure(status, note):
        return {"handoffStatus": status, "handoffSelectionJson": "", "handoffNote": note}


    async def run_module(args):
        selection = parse_object(get_param(args, "selectionJson"), "selectionJson")
        if (
            selection.get("status") != "selected"
            or not model_text(selection.get("selectedDestination"))
            or not model_text(selection.get("studyDirection"))
            or selection.get("selectionSource") not in {"candidate", "manual"}
        ):
            return failure("not_selected", "这轮还没有确认目的地，不能交给景点筛选。")
        conditions = selection.get("conditions")
        if not isinstance(conditions, dict) or not all(model_text(conditions.get(k)) for k in ("departCity", "tripDays")):
            return failure("invalid_selection", "选城结果缺少有效出行条件，请重新比选。")

        raw_context = get_param(args, "requirementsContextJson")
        context = parse_object(raw_context, "requirementsContextJson")
        if raw_context not in (None, ""):
            snapshot = context.get("modelConditions")
            extras = context.get("handoffExtras")
            if (
                context.get("schemaVersion") != "destination-intake-v1"
                or not isinstance(snapshot, dict)
                or not isinstance(extras, dict)
                or any(model_text(snapshot.get(key)) != model_text(conditions.get(key)) for key in FIELDS)
            ):
                return failure("context_mismatch", "已确认城市，但出行条件和本轮选城记录不一致。请重新发起目的地比选。")
            conditions = {**conditions, **{key: value for key, value in extras.items() if key in EXTRAS}}

        handoff = {**selection, "conditions": conditions}
        return {
            "handoffStatus": "ready",
            "handoffSelectionJson": json.dumps(handoff, ensure_ascii=False),
            "handoffNote": "",
        }
    return run_module

_complete = _complete_module()



def _json_data(raw):
    for _ in range(4):
        if isinstance(raw, dict):
            return raw
        if not isinstance(raw, str):
            return {}
        text = raw.strip().lstrip("\ufeff")
        block = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", text, re.I | re.S)
        payload = block[1] if block else text
        try:
            raw = json.loads(payload)
        except (ValueError, TypeError):
            try:
                raw = json.loads(payload.replace("“", '"').replace("”", '"'))
            except (ValueError, TypeError):
                return {}
    return raw if isinstance(raw, dict) else {}


def _first(data, *names):
    for name in names:
        value = data.get(name)
        if value is not None and (not isinstance(value, str) or value.strip()):
            return value
    return None


def _stage_result(data, text, selection=""):
    selected = _json_data(selection)
    context = {**data, "selectionJson": selected}
    return {
        "selectionJson": selection if selected else "",
        "contextJson": json.dumps(context, ensure_ascii=False, separators=(",", ":")),
        "stageText": text,
    }


async def main(args: Args) -> Output:
    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)
    raw = params.get("handoffJson") if isinstance(params, dict) else getattr(params, "handoffJson", None)
    data = _json_data(raw)
    if not data:
        return _stage_result({}, "请提供一个 JSON 对象，包含出行需求；目的地未定时还需候选数据和明确选择。")
    requirements = _first(data, "requirementsJson", "rawRequirements", "requirements")
    if requirements is None:
        requirements = data
    req = await _requirements({"rawRequirements": _json_data(requirements), "travelTimeReply": data.get("travelTimeReply")})
    if req["nextStage"] == "attraction_selection":
        return _stage_result(data, req["replyText"], req["selectionJson"])
    if req["nextStage"] != "destination_comparison":
        return _stage_result(data, req["replyText"])

    intake = await _intake({"requirementsJson": req["requirementsJson"]})
    if intake["bridgeStatus"] != "ready":
        return _stage_result(data, intake["bridgeQuestion"])
    context = _json_data(intake["requirementsContextJson"])
    direction = _first(data, "studyDirection") or _json_data(req["requirementsJson"]).get("studyDirection")
    theme = _first(data, "themeCandidates", "finalContent")
    logistics = _first(data, "logisticsCandidates", "finalContent_1")
    comparison = await _compare({
        **context["modelConditions"],
        "studyDirection": direction,
        "USER_INTERRUPTER_INPUT": _first(data, "directionOption") or "",
        "themeCandidates": {"candidates": theme} if isinstance(theme, list) else theme,
        "logisticsCandidates": {"candidates": logistics} if isinstance(logistics, list) else logistics,
    })
    stage_text = "\n".join((
        req["replyText"], "", "以下比较使用本次提供的候选数据，未调用在线模型或检索。", comparison["comparisonText"],
    ))
    if comparison["status"] != "ready":
        return _stage_result(data, stage_text)

    answer = _first(data, "userChoice", "selectedCity", "cityChoice")
    option = _first(data, "cityOption", "cityChoiceMode")
    if answer is None and option is None:
        return _stage_result(data, stage_text + "\n请明确选定一座候选城市；需要手填时请一并提供 cityOption 和 userChoice。")
    if type(answer) is int:
        answer = str(answer)
    selected = await _select({
        "comparisonJson": comparison["comparisonJson"],
        "USER_INTERRUPTER_INPUT": option,
        "userChoice": answer,
    })
    if not selected["selectedDestination"]:
        return _stage_result(data, stage_text + "\n" + selected["replyText"])
    handoff = await _complete({
        "selectionJson": selected["selectionJson"],
        "requirementsContextJson": intake["requirementsContextJson"],
    })
    if handoff["handoffStatus"] != "ready":
        return _stage_result(data, stage_text + "\n" + handoff["handoffNote"])
    return _stage_result(data, stage_text + "\n" + selected["replyText"], handoff["handoffSelectionJson"])
