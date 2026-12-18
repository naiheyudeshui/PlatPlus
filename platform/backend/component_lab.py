"""Workspace-local component designs and disposable, loopback-only demonstration servers."""
import atexit
import json
import math
import re
import tempfile
import threading
import time

import leases
from access_guard import AccessDenied
from workbench_plugins import ConflictError

LAB = "official.component-lab"
SETTING = "plugin.official.component-lab.designs"


def _require(bench, capability):
    caller = leases.HOLDER.get()
    if not caller or caller.get("plugin") != LAB or caller["kind"] != "pane":
        raise AccessDenied("请从公共组件实验室打开")
    bench.require_tool_service(LAB, capability)


def _check_layout(root, design):
    """Accept only catalog data. Settings may otherwise claim file references."""
    if (not isinstance(design, dict) or set(design) != {"schema", "id", "name", "blocks"}
            or design["schema"] != "platplus.design/v1" or not isinstance(design["blocks"], list)
            or not isinstance(design["name"], str) or not design["name"].strip() or len(design["name"]) > 80
            or not isinstance(design["id"], str) or len(design["id"]) > 100
            or not re.fullmatch(r"[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+", design["id"])):
        raise ValueError("请提供有效的界面设计")
    catalog = {}
    for file in (root / "platform/web/components").glob("*/component.json"):
        entry = json.loads(file.read_bytes())
        if entry.get("designable"):
            catalog[entry["id"]] = entry
    keys, trees, links = set(), set(), set()

    def visit(block, depth=1):
        required = {"key", "id", "version", "props", "slots", "layout"}
        if (not isinstance(block, dict) or not required <= block.keys() <= required | {"treeTarget"}
                or not isinstance(block["key"], str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", block["key"])
                or block["key"] in keys or depth > 6 or len(keys) >= 100
                or not isinstance(block["id"], str) or block["id"] not in catalog
                or any(not isinstance(block[k], dict) for k in ("props", "slots", "layout"))):
            raise ValueError("请检查界面中的组件、编号、数量和嵌套层数")
        keys.add(block["key"])
        spec = catalog[block["id"]]
        if block["version"] != spec["version"]:
            raise ValueError("组件版本不一致")
        if block["id"] == "wb.tree-workspace":
            trees.add(block["key"])
        if "treeTarget" in block:
            if block["id"] not in ("wb.mode-capsule", "wb.search-box") or not isinstance(block["treeTarget"], str):
                raise ValueError("请检查联动目标")
            if block["treeTarget"]:
                links.add(block["treeTarget"])
        for name, value in block["props"].items():
            field = spec.get("properties", {}).get(name)
            if (not field or type(value) not in {"boolean": (bool,), "number": (int, float), "string": (str,)}[field["type"]]
                    or "enum" in field and value not in field["enum"]
                    or isinstance(value, str) and len(value) > 500
                    or field["type"] == "number" and not (
                        -math.inf < value < math.inf and field.get("minimum", -math.inf) <= value <= field.get("maximum", math.inf))):
                raise ValueError("请检查组件参数")
        for name, size in block["layout"].items():
            if type(size) is not int or not (name == "width" and 10 <= size <= 100
                    or name == "height" and (size == 0 or 32 <= size <= 1800)):
                raise ValueError("请检查组件宽高")
        for name, children in block["slots"].items():
            slot = spec.get("slots", {}).get(name)
            if not slot or not isinstance(children, list):
                raise ValueError("请检查组件插槽")
            for child in children:
                if not isinstance(child, dict) or child.get("id") not in slot["accepts"]:
                    raise ValueError("此位置不接受该组件")
                visit(child, depth + 1)

    for block in design["blocks"]:
        visit(block)
    if links - trees:
        raise ValueError("联动目标不在画布中")


def designs(bench, payload=None):
    _require(bench, "components.design")
    current = bench.files.get_setting(SETTING)
    items = current["value"] or {}
    if payload is not None:
        key, revision = payload.get("id"), payload.get("revision")
        if not isinstance(key, str) or not 0 < len(key.strip()) <= 100 or type(revision) is not int:
            raise ValueError("请提供设计编号和版本")
        if revision != items.get(key, {}).get("revision", 0):
            raise ConflictError("设计已更新，请先重新载入")
        if payload.get("remove") is True:
            if not items.pop(key, None):
                raise ValueError("设计不存在")
        else:
            name, design = payload.get("name"), payload.get("design")
            if not isinstance(name, str) or not 0 < len(name.strip()) <= 200 or not isinstance(design, dict):
                raise ValueError("请提供设计名称和布局对象")
            _check_layout(bench.root, design)
            items[key] = {"name": name.strip(), "id": key, "design": design,
                          "revision": current["revision"] + 1}
        bench.files.save_setting(SETTING, items, current["revision"])
    return {"designs": list(items.values())}


def seed(bench):
    """Never copy the parent's database, file storage, active bindings or user preferences."""
    def create(plugin, fn, **args):
        return bench.host.call(plugin, fn, args=args, request_id="lab-" + fn)["value"]
    if "study.mindmap" in bench.host.available:
        create("study.mindmap", "node.create", title="项目开发", content_md="试试拖动此节点，或为它创建子节点。")
    if "study.requirements" in bench.host.available:
        tree = create("study.requirements", "tree.create", title="组件试用")["tree"]
        create("study.requirements", "requirement.create", tree_id=tree["id"], req_id="REQ-LAB-001",
               title="统一搜索框", content_md="把左侧导图中的节点拖到这里，验证来源关联。")
    if "study.tasks" in bench.host.available:
        create("study.tasks", "task.create", values={"title": "验证搜索补全", "duration_min": 25})


class Preview:
    """At most one child per workbench. Close explicitly, on parent shutdown, or after inactivity."""
    def __init__(self, root, assembly, profile):
        self.root, self.assembly = root, assembly
        self.sandbox = (profile or {}).get("id") == "component-lab-sandbox"
        self.lock = threading.Lock()
        self.stop_parent_preview = None
        self.server = self.folder = self.timer = None
        self.touch()

    def touch(self):
        self.last_seen = time.monotonic()

    def handle(self, path, bench):
        _require(bench, "components.preview")
        if path.endswith("/close"):
            if not self.stop_parent_preview:
                raise ValueError("仅可关闭临时工作区")
            threading.Thread(target=self.stop_parent_preview, daemon=True).start()
            return {"closed": True}
        if self.sandbox:
            raise ValueError("已经在临时工作区中")
        from server import create_server
        with self.lock:
            if not self.server:
                folder = tempfile.TemporaryDirectory(prefix="platplus-components-")
                first, second = ({"kind": "leaf", "pluginId": p, "id": p, "instanceId": p}
                                 for p in ("study.mindmap", "study.requirements"))
                tree = {"kind": "split", "orientation": "vertical", "id": "lab", "ratio": 0.5,
                        "first": first, "second": second}
                profile = {"id": "component-lab-sandbox", "title": "组件验证 · 临时工作区",
                           "layout": {"schema": "workbench.layout.bsp/v1", "tree": tree}}
                try:
                    self.server = create_server(0, root=self.root, data_dir=folder.name, assembly=self.assembly,
                                                initialize=seed, profile=profile)
                except Exception:
                    folder.cleanup()
                    raise
                self.folder = folder
                self.server.RequestHandlerClass.preview.stop_parent_preview = self.stop
                threading.Thread(target=self.server.serve_forever, daemon=True).start()
                atexit.register(self.stop)
                self._schedule()
            self.server.RequestHandlerClass.preview.touch()
            return {"url": f"http://127.0.0.1:{self.server.server_port}/"}

    def _schedule(self):
        self.timer = threading.Timer(60, self._expire)
        self.timer.daemon = True
        self.timer.start()

    def _expire(self):
        with self.lock:
            if not self.server:
                return
            if time.monotonic() - self.server.RequestHandlerClass.preview.last_seen < 900:
                self._schedule()
                return
        self.stop()

    def stop(self):
        with self.lock:
            if self.server:
                self.timer.cancel()
                self.server.shutdown()
                self.server.server_close()
                self.server = None
                self.folder.cleanup()
                atexit.unregister(self.stop)
