async def main(args: Args) -> Output:
    import json

    params = getattr(args, "params", args)
    if isinstance(params, dict):
        params = params.get("params", params)
    if isinstance(params, dict):
        raw = params.get("rawRequirements")
    else:
        raw = getattr(params, "rawRequirements", None)

    invalid = {
        "status": "invalid_output",
        "requirementsJson": "",
        "replyText": "刚才没能整理好出行需求，请再发一次你的出行条件。"
    }

    try:
        data = json.loads(raw)
        if not isinstance(data, dict):
            return invalid

        questions = []
        required = (
            ("departCity", "你从哪里出发？"),
            ("destination", "你想去哪里？"),
            ("travelDate", "你打算什么时候出发？"),
        )
        for field, question in required:
            value = data.get(field)
            if not isinstance(value, str) or not value.strip():
                questions.append(question)

        days = data.get("tripDays")
        if isinstance(days, str):
            try:
                days = int(days.strip())
            except ValueError:
                days = None
        if type(days) is not int or days < 1:
            days = None
            questions.append("你打算玩几天？")

        included = data.get("travelTimeIncluded")
        if isinstance(included, str):
            included = {
                "true": True,
                "包含": True,
                "false": False,
                "不包含": False,
                "只算游玩": False,
            }.get(included.strip().lower())
        if not isinstance(included, bool):
            included = None
            duration_label = f"你说的{days}天" if days else "你说的游玩时长"
            questions.append(f"{duration_label}包含往返路上的时间吗？")
        data["travelTimeIncluded"] = included

        data["tripDays"] = days
        data["questions"] = questions[:2]
        data["status"] = "needs_clarification" if questions else "ready"

        if questions:
            reply = "\n".join(data["questions"])
        else:
            duration = (
                f"全程{days}天，包含往返交通"
                if included
                else f"在目的地游玩{days}天，往返交通另计"
            )
            reply = (
                f"已确认：{data['travelDate']}从{data['departCity']}前往"
                f"{data['destination']}。\n时长：{duration}。"
            )
            budget = data.get("budget")
            if isinstance(budget, str) and budget.strip():
                reply += f"\n预算：{budget.strip()}"
            reply += "\n可以开始规划路线。"

        return {
            "status": data["status"],
            "requirementsJson": json.dumps(data, ensure_ascii=False, allow_nan=False),
            "replyText": reply
        }
    except (TypeError, ValueError):
        return invalid
