"""Build the source index and Agent help for REQ-DEV-001 and REQ-HELP-001."""

import argparse
import ast
import json
import posixpath
import re
from pathlib import Path

from help_audit import ROOT, TASKS, audit_help
from manifest_v2 import load_plugin

FUNCTION = "task.create"
ARCHITECTURE = Path("docs/architecture/task-create.md")
INDEX = Path("docs/dev-manual/task-create.md")
AGENT_HELP = TASKS / "docs/agent-actions.json"
TEST_SOURCE = Path("tests/test_pilot_tasks_calendar.py")
TEST_NAME = "test_tasks_tree_categories_tags_and_status"
REQ_LINK = Path("docs/requirements-migration.md")


def python_contract(root, path, name):
    tree = ast.parse((root / path).read_text(encoding="utf-8"), filename=str(path))
    node = next((item for item in tree.body if isinstance(item, ast.FunctionDef) and item.name == name), None)
    if node is None:
        raise ValueError(f"{path}：找不到函数 {name}")
    doc = ast.get_docstring(node)
    if not doc or "REQ-DEV-001" not in doc:
        raise ValueError(f"{path}:{node.lineno}：{name} 缺少关联 REQ-DEV-001 的 Docstring")
    return f"{name}({ast.unparse(node.args)})", doc, node.lineno


def browser_contract(root, path):
    source = (root / path).read_text(encoding="utf-8")
    declaration = re.search(r"^export function (tasksApi\([^\n]*?\))\s*\{", source, re.M)
    if declaration:
        prefix = source[:declaration.start()].rstrip()
        comment_start = prefix.rfind("/**")
        if prefix.endswith("*/") and comment_start != -1 and "*/" not in prefix[comment_start:-2]:
            doc = "\n".join(line.strip().removeprefix("*").strip() for line in
                            prefix[comment_start + 3:-2].strip().splitlines()).strip()
            if "REQ-DEV-001" in doc:
                return declaration[1], doc, source.count("\n", 0, declaration.start()) + 1
    raise ValueError(f"{path}：tasksApi 缺少可读取的导出声明或关联 REQ-DEV-001 的 JSDoc")


def source_line(root, path, pattern):
    for number, line in enumerate((root / path).read_text(encoding="utf-8").splitlines(), 1):
        if pattern.search(line):
            return number
    raise ValueError(f"{path}：找不到 {pattern.pattern}")


def agent_action(plugin, help_topic, help_source):
    declaration = plugin.functions[FUNCTION]
    return {
        "operation": f"{plugin.id}:{FUNCTION}",
        "requirement": "REQ-HELP-001",
        "humanHelp": {"source": help_source, "pageId": help_topic["pageId"], "anchor": help_topic["anchor"]},
        "http": {
            "method": "POST",
            "path": "/api/v2/call",
            "bodySchema": {
                "$schema": "https://json-schema.org/draft/2020-12/schema",
                "type": "object",
                "required": ["plugin", "function", "requestId", "args"],
                "properties": {
                    "plugin": {"const": plugin.id},
                    "function": {"const": FUNCTION},
                    "requestId": {"type": "string", "minLength": 1, "maxLength": 150},
                    "args": plugin.args_schema(FUNCTION),
                },
            },
            "example": {
                "plugin": plugin.id,
                "function": FUNCTION,
                "requestId": "task-create-use-a-new-id",
                "args": {"values": {"title": "写周报"}},
            },
        },
        "declaredReads": declaration.get("reads", []),
        "declaredWrites": declaration.get("writes", []),
        "returnsTable": declaration["returns"],
        "resultPath": "value.item",
        "preconditions": [
            "目标工作台已安装任务列表插件并有可用表绑定。示例使用当前绑定。",
            "values.title 必填，去掉首尾空白后不能为空，输入最多 200 个字符。",
            "创建子任务时传 args.parent_id。父任务应存在并且可用，归档或重复任务不能作为父任务。",
            "每次新建使用新的 requestId。重试同一个请求时保留原 requestId 和原参数。",
        ],
    }


def relative_link(path, anchor=""):
    return posixpath.relpath(path.as_posix(), INDEX.parent.as_posix()) + anchor


def render(root=ROOT):
    plugin = load_plugin(root / TASKS)
    if FUNCTION not in plugin.functions:
        raise ValueError(f"{plugin.id}：缺少函数 {FUNCTION}")
    topic = audit_help(plugin, (FUNCTION,))[FUNCTION]
    declaration = plugin.functions[FUNCTION]
    package = json.loads((plugin.dir / "docs/manual.json").read_text(encoding="utf-8"))
    help_source = next(page["source"] for page in package["pages"]
                       if page["pageId"] == topic["pageId"] and page["locale"] == package["defaultLocale"])

    backend_module, handler = declaration["handler"].split(":")
    backend = TASKS / "backend" / f"{backend_module}.py"
    frontend = TASKS / "web/main.mjs"
    backend_signature, backend_doc, backend_line = python_contract(root, backend, handler)
    frontend_signature, frontend_doc, frontend_line = browser_contract(root, frontend)
    manifest_path = TASKS / "plugin.json"
    manifest_line = source_line(root, manifest_path, re.compile(r'^\s*"task\.create"\s*:'))
    test_line = source_line(root, TEST_SOURCE, re.compile(rf"^    def {TEST_NAME}\("))
    for path in (ARCHITECTURE, REQ_LINK):
        if not (root / path).is_file():
            raise ValueError(f"缺少手册链接 {path}")

    tool = agent_action(plugin, topic, help_source)
    markdown = f"""# 新增任务开发索引

由 `python tooling/build_dev_manual.py` 自动生成，请修改源码注释后重新生成。

`{tool["operation"]}` 对应需求 `REQ-DEV-001` 与 `REQ-HELP-001`。[查找需求]({relative_link(REQ_LINK)}) · [从按钮到数据库]({relative_link(ARCHITECTURE)})

## 公开契约

调用入口为 `{tool["http"]["method"]} {tool["http"]["path"]}`。清单的读取范围是 {", ".join(f"`{item}`" for item in tool["declaredReads"])}，写入范围是 {", ".join(f"`{item}`" for item in tool["declaredWrites"])}。这些名字由宿主解析到工作区里的实际表。[清单中的函数]({relative_link(manifest_path, f"#L{manifest_line}")}) · [Agent 调用说明和参数]({relative_link(AGENT_HELP)})

## 前端适配

`{frontend_signature}` [浏览器入口]({relative_link(frontend, f"#L{frontend_line}")})

{frontend_doc}

## 业务函数

`{backend_signature}` [后端实现]({relative_link(backend, f"#L{backend_line}")})

{backend_doc}

## 验证

现有回归用例通过宿主新增父任务和子任务，检查父子关联和列表结果。[任务回归]({relative_link(TEST_SOURCE, f"#L{test_line}")}) · [用户说明]({relative_link(TASKS / help_source)})
"""
    return {INDEX: markdown, AGENT_HELP: json.dumps({"operations": [tool]}, ensure_ascii=False, indent=2) + "\n"}


def check_generated(root=ROOT):
    stale = [path.as_posix() for path, expected in render(root).items()
             if not (root / path).is_file() or (root / path).read_text(encoding="utf-8") != expected]
    if stale:
        raise ValueError("生成文档缺失或已过期：" + "、".join(stale) + "。请运行 python tooling/build_dev_manual.py")


def main():
    parser = argparse.ArgumentParser(description="生成新增任务的开发索引和 Agent 调用说明")
    parser.add_argument("--check", action="store_true", help="检查生成物是否仍与源码一致")
    args = parser.parse_args()
    try:
        if args.check:
            check_generated()
            print("OK: 新增任务的开发索引、Agent 调用说明与帮助锚点一致")
            return
        for path, content in render().items():
            target = ROOT / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8", newline="\n")
            print(path.as_posix())
    except (OSError, ValueError, SyntaxError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
