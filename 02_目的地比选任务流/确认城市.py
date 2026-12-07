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


async def main(args: Args) -> Output:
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
