import json


async def main(args: Args) -> Output:
    raw = args.params.get("packetJson")
    value = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(value, dict) or value.get("ok") is not True:
        raise ValueError("EMC任务包无效，请检查插件回包")
    export_kind = value.get("exportKind")
    done = "finished" if value.get("finished") is True else (
        "yes" if value.get("done") is True else "no"
    )
    prompt = str(value.get("prompt") or "")
    persona = str(value.get("persona") or "")
    state_raw = value.get("tripStateJson")
    try:
        state = json.loads(state_raw) if isinstance(state_raw, str) else state_raw
    except (ValueError, TypeError):
        state = None
    state = state if isinstance(state, dict) else {}
    waiting = state.get("awaiting") or {}
    waiting = waiting if isinstance(waiting, dict) else {}
    labels = []
    if done == "yes" and value.get("status") == "needs_input":
        kind = waiting.get("kind")
        if kind == "daily_routine":
            labels = ["使用这份作息", "自己修改"]
        elif kind == "destination":
            labels = [item.get("city") for item in waiting.get("options", [])
                      if isinstance(item, dict) and isinstance(item.get("city"), str)]
            labels.append("自己填写")
        elif kind == "daily_targets_confirm":
            labels = ["确认数量", "自己修改"]
        elif kind == "daily_review":
            labels = ["确认每日景点", "自己修改"]
        elif kind == "requirements" and any(
            isinstance(item, dict) and item.get("field") == "travelTimeIncluded"
            for item in waiting.get("questionSpecs", [])
        ):
            labels = ["包含", "不包含", "自己填写"]
    labels = list(dict.fromkeys(label.strip() for label in labels
                               if isinstance(label, str) and label.strip()))[:12]
    # The production plugin projects choices separately and omits the full trip
    # snapshot. An explicitly empty projection also clears previous choices.
    if isinstance(value.get("interactionOptions"), list):
        labels = list(dict.fromkeys(
            item["text"].strip() for item in value["interactionOptions"]
            if isinstance(item, dict) and isinstance(item.get("text"), str)
            and item["text"].strip()
        ))[:18] if done == "yes" and value.get("status") == "needs_input" else []
    if labels:
        done = "multi_choice" if value.get("interactionMode") == "multiple" else "choice"
    if export_kind == "word":
        done = "word"
        prompt = str(value.get("exportWordContent") or "")
        persona = str(value.get("exportTitle") or "行小伴研学行程单")
    elif export_kind == "excel":
        done = str(value.get("exportToFormat") or "xlsx")
        if done not in ("xlsx", "csv"):
            raise ValueError("导出表格格式无效")
        prompt = str(value.get("exportCsvContent") or "")
        persona = str(value.get("exportTitle") or "行小伴研学行程单")
    if export_kind in ("word", "excel") and not prompt:
        raise ValueError("导出内容为空，请先生成有效行程")
    return {
        "prompt": prompt,
        "persona": persona,
        "done": done,
        "replyText": str(value.get("replyText") or "本轮没有可展示的回复，请重试。"),
        "interactionOptions": [{"text": label} for label in labels],
    }
