"""Parse requirement metadata and validate a single requirement tree (REQ-SPEC-005/006)."""

import re
from collections import defaultdict, deque
from dataclasses import dataclass

import yaml
from yaml.constructor import ConstructorError
from yaml.nodes import MappingNode


class MetadataLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        if isinstance(node, MappingNode):
            keys = set()
            for key_node, _ in node.value:
                key = (key_node.tag, str(key_node.value))
                if key in keys:
                    raise ConstructorError(None, None, "YAML 不能重复声明同一个字段", key_node.start_mark)
                keys.add(key)
        return super().construct_mapping(node, deep=deep)


FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
ROUND = re.compile(r"## 第 ([1-9][0-9]*) 轮[ \t]*$")
ROUND_FIELDS = {"### 本轮问题": "question", "### 用户回复": "reply", "### Agent 回复": "response"}
NODE_ID = re.compile(r"(?:(?:REQ|Q)-[A-Z0-9]+(?:-[A-Z0-9]+)*|DISCUSS(?:-[A-Z0-9]+)*)-[0-9]+")


def _metadata_block(content):
    fence = None
    offset = 0
    for number, line in enumerate(content.splitlines(keepends=True), 1):
        start = offset
        offset += len(line)
        match = FENCE.match(line.rstrip("\r\n"))
        if fence is None:
            if not match:
                continue
            fence, info = match.groups()
            if fence[0] == "`" and "`" in info:
                fence = None
                continue
            is_yaml = info.strip().lower() == "yaml"
            first_line = number
            opening = start
            body_start = offset
        elif match and match[1][0] == fence[0] and len(match[1]) >= len(fence) and not match[2].strip():
            if is_yaml:
                return first_line, opening, body_start, start, offset
            fence = None
    if fence is not None and is_yaml:
        raise ValueError(f"正文第 {first_line} 行的 YAML 代码块未关闭")


def parse_metadata(content):
    """Return the first YAML block as a mapping, or None for a legacy node."""
    block = _metadata_block(content)
    if block is None:
        return None
    first_line, _, start, end, _ = block
    try:
        metadata = yaml.load(content[start:end], Loader=MetadataLoader)
    except yaml.YAMLError as exc:
        raise ValueError(f"正文第 {first_line} 行的 YAML 无效：{exc}") from exc
    if not isinstance(metadata, dict):
        raise ValueError(f"正文第 {first_line} 行的 YAML 必须是字段映射")
    req_id = metadata.get("req_id")
    if not isinstance(req_id, str) or not req_id or req_id != req_id.strip():
        raise ValueError(f"正文第 {first_line} 行的 YAML 缺少有效的 req_id")
    return metadata


def update_metadata(content, **changes):
    metadata = parse_metadata(content)
    if metadata is None:
        raise ValueError("正文没有需求 YAML")
    _, _, start, end, _ = _metadata_block(content)
    metadata.update(changes)
    return content[:start] + yaml.safe_dump(metadata, allow_unicode=True, sort_keys=False) + content[end:]


def metadata_references(metadata, req_id):
    """Whether structured fields link to a particular requirement or question."""
    return (
        any(metadata.get(field) == req_id for field in ("target_req", "origin_question"))
        or any(isinstance(values, list) and req_id in values
               for values in (metadata.get("depends_on"), metadata.get("related_reqs")))
    )


def update_section(content, heading, value, *, append=False):
    sections = [(start, end, title) for start, end, title in _headings(content) if title.startswith("## ")]
    for index, (_, body, title) in enumerate(sections):
        if title == heading:
            end = sections[index + 1][0] if index + 1 < len(sections) else len(content)
            tail = "\n" + content[end:] if end < len(content) else ""
            return content[:end if append else body].rstrip() + "\n\n" + value + "\n" + tail
    return content.rstrip() + "\n\n" + heading + "\n\n" + value + "\n"


def _headings(content):
    """Return heading offsets outside fenced examples."""
    fence = None
    offset = 0
    for line in content.splitlines(keepends=True):
        stripped = line.rstrip("\r\n")
        match = FENCE.match(stripped)
        if fence:
            if match and match[1][0] == fence[0] and len(match[1]) >= len(fence) and not match[2].strip():
                fence = None
        elif match and (match[1][0] != "`" or "`" not in match[2]):
            fence = match[1]
        elif stripped.startswith(("## ", "### ")):
            yield offset, offset + len(line), stripped.rstrip()
        offset += len(line)


def discussion_conclusion(content):
    headings = [(start, end, heading) for start, end, heading in _headings(content) if heading.startswith("## ")]
    for index, (_, end, heading) in enumerate(headings):
        if heading == "## 结论":
            boundary = headings[index + 1][0] if index + 1 < len(headings) else len(content)
            return content[end:boundary].strip()
    return ""


def discussion_rounds(content, metadata=None):
    """Return ordered discussion rounds from a Markdown question, or [] for a legacy node."""
    metadata = parse_metadata(content) if metadata is None else metadata
    if not metadata or metadata.get("node_type") != "QUESTION" or "discussion_format" not in metadata:
        return []
    if metadata["discussion_format"] != "rounds/v1":
        raise ValueError("未知的问题讨论格式")
    if any(key in metadata for key in ("question", "recommendation", "answer", "decision")):
        raise ValueError("问题、建议和回复应写在正文轮次中")
    headings = list(_headings(content))
    rounds = []
    current = None
    for index, (_, end, heading) in enumerate(headings):
        match = ROUND.fullmatch(heading)
        if match:
            if int(match[1]) != len(rounds) + 1:
                raise ValueError("讨论轮次须从第 1 轮连续编号")
            current = {"number": len(rounds) + 1}
            rounds.append(current)
        elif heading.startswith("## "):
            current = None
        elif heading in ROUND_FIELDS and current is not None:
            field = ROUND_FIELDS[heading]
            expected = tuple(ROUND_FIELDS.values())[len(current) - 1:len(current)]
            if (field,) != expected:
                raise ValueError("每轮按本轮问题、用户回复、Agent 回复排列")
            boundary = next((offset for offset, _, other in headings[index + 1:]
                             if other.startswith("## ") or other in ROUND_FIELDS), len(content))
            current[field] = content[end:boundary].strip()
    if not rounds or any(not row.get("question") or row.keys() != {"number", *ROUND_FIELDS.values()} for row in rounds):
        raise ValueError("每轮需要本轮问题、用户回复和 Agent 回复三个小节")
    if any(not row["reply"] or not row["response"] for row in rounds[:-1]):
        raise ValueError("请保留之前各轮的用户回复和 Agent 回复")
    if rounds[-1]["response"] and not rounds[-1]["reply"]:
        raise ValueError("请先填写本轮用户回复")
    conclusions = [index for index, (_, _, heading) in enumerate(headings) if heading == "## 结论"]
    if len(conclusions) > 1 or (conclusions and any(ROUND.fullmatch(heading) for _, _, heading in headings[conclusions[0] + 1:])):
        raise ValueError("结论只能写一次，放在最后一轮之后")
    if metadata.get("status") in ("RESOLVED", "CLOSED"):
        if not rounds[-1]["reply"] or not rounds[-1]["response"] or not discussion_conclusion(content):
            raise ValueError("已答或已回收的问题需要在正文记录结论")
    elif conclusions:
        raise ValueError("待定问题请在用户明确确认后再记录结论")
    return rounds


def render_round(number, question, reply="", response=""):
    return (f"## 第 {number} 轮\n\n### 本轮问题\n\n{question.strip()}\n\n"
            f"### 用户回复\n\n{reply.strip()}\n\n### Agent 回复\n\n{response.strip()}\n")


def new_question(req_id, parent, prompt):
    metadata = dict(req_id=req_id, node_type="QUESTION", status="OPEN", parent=parent,
                    discussion_format="rounds/v1", disposition="", target_req="")
    validate_discussion_entry(prompt)
    return "```yaml\n" + yaml.safe_dump(metadata, allow_unicode=True, sort_keys=False) + "```\n\n" + render_round(1, prompt)


def migrate_open_question(content):
    """Convert an open legacy question while retaining its original text and answer."""
    metadata = parse_metadata(content)
    if not metadata or metadata.get("node_type") != "QUESTION" or metadata.get("status") != "OPEN":
        raise ValueError("需要一条待定问题")
    if "discussion_format" in metadata:
        discussion_rounds(content, metadata)
        return content
    _, opening, _, _, end = _metadata_block(content)
    rest = (content[:opening] + content[end:]).strip()
    reply = metadata.pop("answer", "") or ""
    decision = metadata.pop("decision", "") or ""
    question = metadata.pop("question", "")
    recommendation = metadata.pop("recommendation", "")
    # Preserve the legacy wording and lower the original section headings into round one.
    for start, _, heading in reversed(list(_headings(rest))):
        rest = rest[:start] + "#" * (4 - len(heading.split()[0])) + rest[start:]
    rest = re.sub(r"(?ms)^#### 回答方式[ \t]*\n.*?(?=^#### |\Z)", "", rest).strip()
    rest = re.sub(r"(?m)^先按 (.*?)[。.]?请在 .*?填写决定[。.]$", r"先按 \1。", rest)
    if question and question not in rest:
        rest += "\n\n" + str(question)
    if recommendation and "#### 建议" not in rest:
        rest += "\n\n#### 原建议\n\n" + str(recommendation)
    if decision:
        reply = "\n\n".join(filter(None, (str(reply).rstrip(), f"原记录中的选择为 {decision}。")))
    metadata["discussion_format"] = "rounds/v1"
    updated = "```yaml\n" + yaml.safe_dump(metadata, allow_unicode=True, sort_keys=False) + "```\n\n"
    updated += render_round(1, rest or question, str(reply))
    discussion_rounds(updated, metadata)
    return updated


def validate_discussion_entry(value):
    value = value.strip()
    if not value:
        raise ValueError("请填写这轮的内容")
    if any(heading.startswith("## ") or heading in ROUND_FIELDS for _, _, heading in _headings(value)):
        raise ValueError("回复中的小标题请使用四级标题（####）")
    return value


def append_discussion(content, section, value, number):
    value = validate_discussion_entry(value)
    metadata = parse_metadata(content)
    rounds = discussion_rounds(content, metadata)
    if not rounds or metadata.get("status") != "OPEN":
        raise ValueError("这条讨论当前不可续写")
    latest = rounds[-1]
    if latest["number"] != number:
        raise ValueError("讨论轮次已变化，请重新打开问题")
    if section == "conclusion":
        if not latest["response"]:
            raise ValueError("请先完成本轮回复，再记录结论")
        updated = update_metadata(content, status="RESOLVED")
        updated = updated.rstrip() + "\n\n## 结论\n\n" + value + "\n"
        discussion_rounds(updated)
        return updated
    anchors = list(_headings(content))
    start = next(offset for offset, _, heading in anchors if heading == f"## 第 {latest['number']} 轮")
    stop = next((offset for offset, _, heading in anchors if offset > start and heading.startswith("## ")), len(content))
    if section == "next":
        if not latest["response"]:
            raise ValueError("请先完成本轮回复，再开下一轮")
        updated = content[:stop].rstrip() + "\n\n" + render_round(latest["number"] + 1, value)
    else:
        if section not in ("reply", "response") or latest[section]:
            raise ValueError("该栏已有内容，请开始下一轮或由维护者修订正文")
        if section == "response" and not latest["reply"]:
            raise ValueError("请先填写本轮用户回复")
        heading = next(name for name, field in ROUND_FIELDS.items() if field == section)
        _, end, _ = next(item for item in anchors if start < item[0] < stop and item[2] == heading)
        updated = content[:end] + "\n" + value + "\n\n" + content[end:stop].lstrip("\r\n")
    if stop < len(content):
        updated = updated.rstrip() + "\n\n" + content[stop:]
    discussion_rounds(updated, metadata)
    return updated


@dataclass(frozen=True)
class RequirementNode:
    req_id: str
    parent_req_id: str | None
    position: int
    title: str
    content_md: str
    source_node_id: str | None = None


@dataclass(frozen=True)
class RequirementTree:
    title: str
    content_md: str
    source_node_id: str | None
    nodes: tuple[RequirementNode, ...]
    source_url: str | None = None
    source_config_id: str | None = None
    source_tree_name: str | None = None


def validate_tree(tree):
    """Return parent-first nodes in sibling order after checking identity and structure."""
    if not isinstance(tree.title, str) or not tree.title.strip():
        raise ValueError("需求树需要标题")
    seen = {tree.source_node_id} if tree.source_node_id is not None else set()
    by_id = {}
    children = defaultdict(list)
    for node in tree.nodes:
        if type(node.position) is not int or node.position < 0:
            raise ValueError(f"{node.req_id}：兄弟节点顺序必须是非负整数")
        if node.req_id in by_id:
            raise ValueError(f"重复 req_id：{node.req_id}")
        if node.source_node_id is not None and node.source_node_id in seen:
            raise ValueError(f"重复来源节点 ID：{node.source_node_id}")
        if node.source_node_id is not None:
            seen.add(node.source_node_id)
        try:
            metadata = parse_metadata(node.content_md)
        except ValueError as exc:
            raise ValueError(f"{node.req_id}：{exc}") from exc
        if metadata is None or metadata["req_id"] != node.req_id:
            raise ValueError(f"{node.req_id}：正文 YAML 的 req_id 与节点编号不一致")
        try:
            discussion_rounds(node.content_md, metadata)
        except ValueError as exc:
            raise ValueError(f"{node.req_id}：{exc}") from exc
        by_id[node.req_id] = node
        children[node.parent_req_id].append(node)

    for parent, siblings in children.items():
        if parent is not None and parent not in by_id:
            raise ValueError(f"{siblings[0].req_id}：缺少父节点 {parent}")
        siblings.sort(key=lambda node: node.position)
        if any(node.position != index for index, node in enumerate(siblings)):
            raise ValueError(f"{parent or tree.title} 下的兄弟节点顺序必须从 0 连续编号")
        for node in siblings:
            if node.parent_req_id == node.req_id:
                raise ValueError(f"{node.req_id}：节点不能以自身为父节点")

    ordered = []
    queue = deque(children[None])
    while queue:
        node = queue.popleft()
        ordered.append(node)
        queue.extend(children[node.req_id])
    if len(ordered) != len(by_id):
        visited = {node.req_id for node in ordered}
        raise ValueError(f"节点存在父子环，无法从根访问：{', '.join(sorted(by_id.keys() - visited))}")
    return tuple(ordered)


def tree_from_snapshot(snapshot):
    """Convert the offline snapshot to a tree for preview, using its listed sibling order."""
    if not isinstance(snapshot, dict) or snapshot.get("schema") != "platplus.requirements-snapshot/v1":
        raise ValueError("需要 platplus.requirements-snapshot/v1 只读快照")
    rows = snapshot["nodes"]
    by_source = {row["node_id"]: row for row in rows}
    if len(by_source) != len(rows):
        raise ValueError("快照含重复 node_id")
    root_id = snapshot["root_node_id"]
    if root_id not in by_source:
        raise ValueError("快照缺少根节点")
    root = by_source[root_id]
    ids = {}
    for key, row in by_source.items():
        if key == root_id:
            continue
        try:
            metadata = parse_metadata(row["content_md"])
        except ValueError as exc:
            raise ValueError(f"{row['title']} ({key})：{exc}") from exc
        if metadata is None:
            raise ValueError(f"{row['title']} ({key})：旧节点缺少 YAML，需补充 req_id 后再导出")
        ids[key] = metadata["req_id"]
    nodes = []
    positions = defaultdict(int)
    for key, row in by_source.items():
        if key == root_id:
            continue
        parent = row["parent_id"]
        if parent != root_id and parent not in ids:
            raise ValueError(f"{ids[key]}：快照缺少父节点 {parent}")
        nodes.append(RequirementNode(ids[key], ids.get(parent), positions[parent], row["title"], row["content_md"], key))
        positions[parent] += 1
    return RequirementTree(root["title"], root["content_md"], root_id, tuple(nodes),
                           snapshot["source"], snapshot["tree"]["config_id"], snapshot["tree"]["name"])
