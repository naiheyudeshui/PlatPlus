"""Compile adjacent component descriptors, instructions and executable examples for offline use."""
import argparse
import json
import re
from pathlib import Path

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"'?]+)""")


def consumers(root):
    # Walk actual module imports, including relative paths and query-string revisions.
    found = {}
    sources = [(p, json.loads((p.parent.parent / "plugin.json").read_bytes())["id"])
               for p in sorted(root.glob("plugins/official/*/web/main.mjs"))]
    sources.append((root / "apps/workbench/app.mjs", "工作台"))
    for entry, name in sources:
        pending, visited = [entry], set()
        while pending:
            path = pending.pop()
            if path in visited or not path.is_file() or not path.is_relative_to(root) or "vendor" in path.parts:
                continue
            visited.add(path)
            found.setdefault(path.relative_to(root).as_posix(), set()).add(name)
            if path.name in ("catalog.generated.mjs", "catalog.mjs"):
                continue
            for ref in IMPORT.findall(path.read_text(encoding="utf-8")):
                if ref.startswith(("/platform/", ".")) and ref.endswith(".mjs"):
                    pending.append(((root / ref[1:]) if ref.startswith("/") else (path.parent / ref)).resolve())
    return found


def build(root=ROOT, *, check=False):
    root = root.resolve()
    web = root / "platform/web"
    base = web / "components"
    schema = Draft202012Validator(json.loads((root / "spec/contracts/component.schema.json").read_bytes()))
    used = consumers(root)
    registered, imports, factories = {}, [], []
    pages = ["# 公共组件使用手册", (base / "README.md").read_text(encoding="utf-8").strip()]
    demos, titles = set(), set()
    for folder in sorted(p for p in base.iterdir() if p.is_dir() and not p.name.startswith((".", "_"))):
        path = folder / "component.json"
        if not path.is_file():
            raise ValueError(f"{folder}: 缺少 component.json")
        record = json.loads(path.read_bytes())
        schema.validate(record)
        key, folder = record["id"], path.parent
        if key in registered or not re.fullmatch("[a-z][a-z0-9-]*", folder.name):
            raise ValueError(f"{path}: 组件编号重复或目录名不合法")
        title = record.get("name", {}).get("zh-CN", "").strip()
        if not title or title in titles or not record.get("description", {}).get("zh-CN", "").strip():
            raise ValueError(f"{path}: 缺少名称或说明，或组件名称重复")
        titles.add(title)
        if not record.get("entry") or record["version"] != record["distribution"]["version"]:
            raise ValueError(f"{path}: 入口缺失或版本不一致")
        if record.get("demo"):
            if record["demo"] in demos or record["demo"] != folder.name:
                raise ValueError(f"{path}: 样例编号重复或与目录不一致")
            demos.add(record["demo"])
        registered[key] = record
        for field in ("entry", "style"):
            if field not in record and field == "style":
                continue
            target = (root / record[field]).resolve()
            if not target.is_relative_to(web) or not target.is_file():
                raise ValueError(f"{path}: 找不到组件的 {field}")
        for field in record.get("properties", {}).values():
            Draft202012Validator(field).validate(field["default"])
        manual = (folder / "README.md").read_text(encoding="utf-8").strip()
        if manual.splitlines()[:1] != ["# " + title]:
            raise ValueError(f"{path}: 说明书标题应与组件名称一致")
        for heading in ("接入", "分工", "验证"):
            if f"## {heading}\n" not in manual:
                raise ValueError(f"{path}: 说明书缺少 {heading}")
        if record.get("demo"):
            example = folder / "examples.mjs"
            if not example.is_file() or "export function mount(" not in example.read_text(encoding="utf-8"):
                raise ValueError(f"{path}: 缺少可运行的 mount 样例")
            name = f"example{len(imports)}"
            imports.append(f"import {{mount as {name}}} from './{folder.name}/examples.mjs';")
            factories.append(f"  '{key}': {name},")
        elif record.get("designable"):
            raise ValueError(f"{path}: 可拼装组件需要样例")
        props = {k: v["default"] for k, v in record.get("properties", {}).items()}
        code = "import {mountComponent} from '/platform/web/components/catalog.mjs';\n\n"
        code += f"export function mount(container) {{\n  return mountComponent('{key}', container, {{\n"
        code += f"    props: {json.dumps(props, ensure_ascii=False)},\n"
        code += "    emit(name, value) { console.log(name, value); }\n  });\n}"
        if key == "wb.toolbar":
            code = code.replace("    props:", "    slots: {center: [document.createTextNode('项目管理')]},\n    props:")
        params = "\n".join(f"- {v['title']} \x60{k}\x60，默认值为 \x60{v['default']}\x60。" for k, v in record.get("properties", {}).items())
        manual += f"\n\n组件编号为 \x60{key}\x60，版本为 {record['version']}。入口见 \x60{record['entry']}\x60。"
        if record.get("events"):
            manual += "\n\n可监听的事件有 " + "、".join(f"\x60{event}\x60" for event in record["events"]) + "。"
        if record.get("services"):
            manual += "\n\n接入业务时可能用到 " + "、".join(record["services"]) + "。"
        for slot, spec in record.get("slots", {}).items():
            manual += f"\n\n{spec['title']}区域 \x60{slot}\x60 可放入 " + "、".join(spec["accepts"]) + "。"
        if params:
            manual += "\n\n## 参数\n\n" + params
        record.update(consumers=sorted(used.get(record["entry"], ())), manual=manual, code=code if record.get("demo") else "")
        page = manual.replace("\n## ", "\n### ").replace("# ", "## ", 1)
        page = re.sub(r"^### (.+)$", lambda m: f"### {record['name']['zh-CN']} · {m[1]}", page, flags=re.M)
        if record["consumers"]:
            page += "\n\n导入此文件的入口包括 " + "、".join(record["consumers"]) + "。"
        if record["code"]:
            page += "\n\n\x60\x60\x60javascript\n" + code + "\n\x60\x60\x60"
        pages.append(page)
    for key, item in registered.items():
        for slot in item.get("slots", {}).values():
            for accepted in slot["accepts"]:
                if not registered.get(accepted, {}).get("designable"):
                    raise ValueError(f"{key}: 找不到可放入的组件 {accepted}")
    if not registered:
        raise ValueError("没有登记任何组件")
    code = "\n".join(["// Generated by tooling/build_component_catalog.py. Edit the adjacent source files.", *imports,
                      "export const factories = {", *factories, "};",
                      "export const componentCatalog = " + json.dumps(list(registered.values()), ensure_ascii=False, indent=2) + ";", ""])
    outputs = {base / "catalog.generated.mjs": code, root / "platform/system/help/docs/components.md": "\n\n".join(pages) + "\n"}
    for path, text in outputs.items():
        if not check:
            path.write_bytes(text.encode())
        elif not path.exists() or path.read_text(encoding="utf-8") != text:
            raise ValueError(f"{path} 与组件源码不一致，请运行 python tooling/build_component_catalog.py")
    return registered


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    print(len(build(check=parser.parse_args().check)), "components")
