import json
import re


CATEGORIES = {"历史与民族文化", "红色教育", "工业文明", "生态与地域文化"}


async def main(args: Args) -> Output:
    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)
    raw = params.get("rawDirections") if isinstance(params, dict) else getattr(params, "rawDirections", None)

    for _ in range(2):
        if not isinstance(raw, str):
            break
        raw = raw.strip()
        fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", raw, flags=re.S | re.I)
        try:
            raw = json.loads(fenced.group(1) if fenced else raw)
        except (ValueError, TypeError):
            raw = None
            break

    items = raw.get("options") if isinstance(raw, dict) else None
    options = []
    seen = set()
    if isinstance(items, list):
        for item in items[:12]:
            if not isinstance(item, dict):
                continue
            category = item.get("category")
            focus = item.get("focus")
            if not isinstance(category, str) or not isinstance(focus, str):
                continue
            category, focus = category.strip(), focus.strip()
            if category not in CATEGORIES or not re.fullmatch(r"[\u4e00-\u9fff、·]{2,16}", focus):
                continue
            label = category + "｜" + focus
            if label not in seen:
                seen.add(label)
                options.append({"text": label})
            if len(options) == 3:
                break

    options.extend([{"text": "综合比较"}, {"text": "自己填写"}])
    return {"directionOptions": options}
