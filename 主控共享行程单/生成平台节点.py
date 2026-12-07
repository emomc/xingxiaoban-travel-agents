"""Build one self-contained Chaoxing Python node from the local specialist scripts."""

import ast
from pathlib import Path
from textwrap import indent

from 角色执行 import STEPS
from 续办景点 import MANUAL_REQUEST


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


def source(path):
    return path.read_text(encoding="utf-8-sig").rstrip()


def factory(name, body, values):
    return f"def {name}():\n" + indent(body + f"\nreturn {values}\n", "    ")


def without(text, predicate):
    lines = text.splitlines()
    for node in reversed(ast.parse(text).body):
        if predicate(node):
            del lines[node.lineno - 1:node.end_lineno]
    return "\n".join(lines)


def build(*, full, preview=False, dialog=False):
    paths = list(dict.fromkeys(info[0] for role, stages in STEPS.items()
                               for step, info in stages.items()
                               if full or (preview and role == "03") or
                               (role, step) in {("01", "analyze"), ("02", "intake"), ("03", "intake")}))
    pieces = ["# 伴小行共享行程单；自动生成，粘贴至超星代码节点。\n"]
    if preview:
        pieces.append("# 只复检手填景点并返回草案，不能确认或进入交通。\n")
    elif not full:
        pieces.append("# 此入口版只执行需求、选城和景点准备。\n")
    pieces.extend(factory(f"_role_node_{i}", source(ROOT / path), "main") for i, path in enumerate(paths))
    loader = "@lru_cache(maxsize=24)\ndef _load(path):\n    factory = {\n" + "".join(
        f"        {path!r}: _role_node_{i},\n" for i, path in enumerate(paths)
    ) + "    }.get(path)\n    if factory is None:\n        raise ValueError('这一步尚未接入此任务流。')\n    return factory()\n"
    adapter = source(HERE / "角色执行.py")
    for old in ("from pathlib import Path", "from runpy import run_path", "ROOT = Path(__file__).resolve().parent.parent"):
        adapter = adapter.replace(old, "")
    start = adapter.index("@lru_cache(maxsize=24)\ndef _load(")
    end = adapter.index("\n\nasync def execute", start)
    adapter = adapter[:start] + loader + adapter[end:]
    pieces.append(factory("_execution", adapter, "execute"))
    pieces.append("execute = _execution()\n")
    pieces.append(factory("_state", source(HERE / "行程状态.py"), "StateError, apply_confirmation, load_state, record_artifact"))
    pieces.append("StateError, apply_confirmation, load_state, record_artifact = _state()\n")
    pieces.append(factory("_dispatch", source(HERE / "角色分派.py"), "plan"))
    pieces.append("plan = _dispatch()\n")
    if full or preview:
        manual = without(source(HERE / "续办景点.py"), lambda node: isinstance(node, ast.ImportFrom)
                         and node.module == "角色执行")
        pieces.append(factory("_manual", manual, "MANUAL_REQUEST, resume_manual"))
        pieces.append("MANUAL_REQUEST, resume_manual = _manual()\n")
    else:
        pieces.append(f"MANUAL_REQUEST = {MANUAL_REQUEST!r}\n")
    body = without(source(HERE / "主控入口.py"), lambda node: isinstance(node, ast.ImportFrom)
                   and node.module in {"行程状态", "角色分派", "角色执行", "续办景点"})
    if not full and not preview:
        body = body.replace("PLATFORM_HAS_CONTINUATION = True", "PLATFORM_HAS_CONTINUATION = False")
    if not full:
        body = body.replace("PLATFORM_CAN_CONFIRM_SPOTS = True", "PLATFORM_CAN_CONFIRM_SPOTS = False")
    pieces.append(body)
    if dialog:
        for filename, alias, exports in (
            ("续办需求选城.py", "_intake", "resume_intake"),
            ("续办修改.py", "_update", "propose_update, continue_update"),
        ):
            helper = without(source(HERE / filename), lambda node: isinstance(node, ast.ImportFrom)
                             and node.module in {"行程状态", "角色分派", "角色执行"})
            pieces.append(factory(alias, helper, exports))
            pieces.append(f"{exports} = {alias}()\n")
        conversational = without(source(HERE / "对话总控.py"), lambda node: isinstance(node, ast.ImportFrom)
                                 and node.module in {"行程状态", "主控入口", "续办需求选城", "续办修改", "续办景点"})
        pieces.append(conversational)
        pieces.append("return await dialog_platform_main(args)\n")
    else:
        pieces.append("return await platform_main(args)\n")
    # Keep all bindings inside main: the platform injects globals such as execute.
    text = "async def main(args: Args) -> Output:\n" + indent("\n\n".join(pieces), "    ")
    compile(text, "平台主控代码节点.py", "exec")
    return text


if __name__ == "__main__":
    for name, full, preview in (("平台入口代码节点.txt", False, False),
                                ("平台景点预检代码节点.txt", False, True),
                                ("平台八角色代码节点.txt", True, False)):
        result = build(full=full, preview=preview)
        (HERE / name).write_text(result, encoding="utf-8", newline="\n")
        print(f"{name}: {len(result):,} chars")
    result = build(full=True, dialog=True)
    (HERE / "平台连续对话代码节点.txt").write_text(result, encoding="utf-8", newline="\n")
    print(f"平台连续对话代码节点.txt: {len(result):,} chars")
