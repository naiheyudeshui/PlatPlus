"""Render an editable Markdown copy of a requirement tree and read it back."""

import json
import re
from dataclasses import replace

from requirements_core import RequirementNode, RequirementTree, validate_tree


HEADER = "<!-- platplus.requirements-markdown/v1"
ESCAPES = re.compile(r"([\\`*_\[\]<>#~])")
UNESCAPE = re.compile(r"\\([\\`*_\[\]<>#~])")
SOURCE_FIELDS = ("source_node_id", "source_url", "source_config_id", "source_tree_name")


def _heading(title):
    if not isinstance(title, str) or not title.strip() or "\n" in title or "\r" in title:
        raise ValueError("Markdown 导出的标题需要是一行文字")
    return ESCAPES.sub(r"\\\1", title)


def _metadata(name, values, fence):
    encoded = json.dumps(values, ensure_ascii=False, separators=(",", ":"))
    # Keep every metadata value inside the comment, even an ID containing its end marker.
    encoded = encoded.replace(">", r"\u003e")
    return f"{name}\n{encoded}\n{fence}\n-->\n"


def export_markdown(tree):
    """Use visible headings and lossless Markdown payloads with collision-free comments."""
    nodes = validate_tree(tree)
    fence = "platplus-end"
    bodies = [tree.content_md, *(node.content_md for node in nodes)]
    while any(f"\n<!-- {fence} -->" in f"\n{body}" for body in bodies):
        fence += "-"
    end = f"\n<!-- {fence} -->\n"
    result = [_metadata(HEADER, {field: getattr(tree, field) for field in SOURCE_FIELDS}, fence)]
    result.extend([f"\n# {_heading(tree.title)}\n\n", tree.content_md, end])
    for item in nodes:
        result.append("\n" + _metadata("<!-- platplus.node", {
            "req_id": item.req_id, "parent_req_id": item.parent_req_id, "position": item.position,
            "source_node_id": item.source_node_id,
        }, fence))
        result.extend([f"\n## {_heading(item.title)}\n\n", item.content_md, end])
    return "".join(result)


def _read_metadata(text, name, expected):
    fields = text.split("\n", 4)
    if len(fields) != 5 or fields[0] != name or fields[3] != "-->" or not re.fullmatch("platplus-end-*", fields[2]):
        raise ValueError(f"Markdown 缺少有效的 {name.removeprefix('<!-- ')} 字段")
    data = json.loads(fields[1])
    if not isinstance(data, dict) or data.keys() != set(expected):
        raise ValueError("Markdown 的树或节点字段不完整")
    return data, fields[2], fields[4]


def _read_section(text, prefix, fence):
    if not text.startswith(f"\n{prefix} "):
        raise ValueError("Markdown 缺少树标题或节点标题")
    heading, separator, remainder = text[1:].partition("\n\n")
    title = UNESCAPE.sub(r"\1", heading.removeprefix(prefix + " "))
    body, end, rest = remainder.partition(f"\n<!-- {fence} -->\n")
    if not separator or not end:
        raise ValueError(f"{title}：Markdown 正文区块缺少结束标记")
    _heading(title)
    return title, body, rest


def import_markdown(text):
    """Read a requirements Markdown artifact, preserving original Markdown text and order."""
    source, fence, text = _read_metadata(text, HEADER, SOURCE_FIELDS)
    title, body, text = _read_section(text, "#", fence)
    nodes = []
    while text:
        if not text.startswith("\n"):
            raise ValueError("Markdown 节点之间需要空行")
        fields, marker, text = _read_metadata(
            text[1:], "<!-- platplus.node", ("req_id", "parent_req_id", "position", "source_node_id"))
        if marker != fence:
            raise ValueError("Markdown 的正文边界标记与树头不一致")
        name, content, text = _read_section(text, "##", fence)
        nodes.append(RequirementNode(title=name, content_md=content, **fields))
    tree = RequirementTree(title=title, content_md=body, nodes=tuple(nodes), **source)
    return replace(tree, nodes=validate_tree(tree))
