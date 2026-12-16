"""Preview a three-way merge of one requirement tree using its last common version."""

from collections import defaultdict
from dataclasses import asdict, dataclass, replace
from functools import cmp_to_key
from graphlib import CycleError, TopologicalSorter
from itertools import combinations

from requirements_core import RequirementTree, _metadata_block, parse_metadata, update_metadata, validate_tree


@dataclass(frozen=True)
class MergeConflict:
    req_id: str | None
    field: str
    kind: str
    base: object
    local: object
    remote: object
    message: str


@dataclass(frozen=True)
class MergePreview:
    tree: RequirementTree | None
    conflicts: tuple[MergeConflict, ...]


def _fields(base, local, remote, fields, identifier, conflicts):
    values = {}
    for field in fields:
        before, left, right = (getattr(version, field) for version in (base, local, remote))
        if left == right or right == before:
            values[field] = left
        elif left == before:
            values[field] = right
        else:
            kind = "move" if field == "parent_req_id" else "edit"
            conflicts.append(MergeConflict(identifier, field, kind, before, left, right,
                                           "在本地和图谱版本中选择，或修改后重新预览"))
    return values


def _by_id(tree):
    by_id = {}
    for node in validate_tree(tree):
        metadata = parse_metadata(node.content_md)
        if node.parent_req_id is not None and "parent" in metadata and metadata["parent"] != node.parent_req_id:
            raise ValueError(f"{node.req_id}：YAML parent 与树中的父节点不一致")
        by_id[node.req_id] = node
    return by_id


def _deletions(base, version, markers, side):
    selected = set(markers)
    if unknown := selected - base.keys():
        raise ValueError(f"{side}删除标记不存在于共同版本：{', '.join(sorted(unknown))}")
    if present := selected & version.keys():
        raise ValueError(f"{side}仍有节点，不能同时声明删除：{', '.join(sorted(present))}")
    return selected


def _content_without_parent(content):
    metadata = parse_metadata(content)
    _, opening, _, _, ending = _metadata_block(content)
    return content[:opening], content[ending:], {key: value for key, value in metadata.items() if key != "parent"}


def _logical_content(base, version):
    if version.parent_req_id != base.parent_req_id and (
        _content_without_parent(version.content_md) == _content_without_parent(base.content_md)
    ):
        # Moving a node also changes its YAML parent. Merge its prose independently.
        return base.content_md
    return version.content_md


def _deletion_conflict(base, other, base_nodes, other_nodes):
    if base.parent_req_id != other.parent_req_id:
        return "delete-move"
    for sibling in base_nodes.values():
        current = other_nodes.get(sibling.req_id)
        if (sibling.req_id != base.req_id and sibling.parent_req_id == base.parent_req_id
                and current is not None and current.parent_req_id == base.parent_req_id
                and (sibling.position < base.position) != (current.position < other.position)):
            return "delete-move"
    if (base.title, base.content_md) != (other.title, other.content_md):
        return "delete-edit"
    return None


def _reference_conflicts(merged, deleted, versions):
    conflicts = []
    for identifier, node in merged.items():
        metadata = parse_metadata(node.content_md)
        for field in ("depends_on", "related_reqs", "origin_question", "target_req"):
            values = metadata.get(field)
            targets = [values] if isinstance(values, str) else values if isinstance(values, list) else []
            broken = {value for value in targets if isinstance(value, str)} & deleted
            if broken:
                history = [parse_metadata(version[identifier].content_md).get(field) if identifier in version else None
                           for version in versions]
                message = f"保留的 {identifier} 仍通过 {field} 引用已删除的 {', '.join(sorted(broken))}，请先处理引用"
                conflicts.append(MergeConflict(identifier, field, "delete-reference", *history, message))
    return conflicts


def _merge_nodes(base, local, remote, local_deleted, remote_deleted, root_title, conflicts):
    merged = {}
    for identifier in sorted(base.keys() | local.keys() | remote.keys()):
        before, left, right = (nodes.get(identifier) for nodes in (base, local, remote))
        if before is None:
            if left is not None and right is not None and (
                (left.parent_req_id, left.title, left.content_md) != (right.parent_req_id, right.title, right.content_md)
            ):
                conflicts.append(MergeConflict(identifier, "node", "new-id", None, asdict(left), asdict(right),
                                               "相同编号有不同新增内容，选择一份或为另一份分配新编号"))
                continue
            merged[identifier] = right if right is not None else replace(left, source_node_id=None)
            continue

        if identifier in local_deleted or identifier in remote_deleted:
            other = right if identifier in local_deleted else left
            version = remote if identifier in local_deleted else local
            kind = _deletion_conflict(before, other, base, version) if other is not None else None
            if kind:
                conflicts.append(MergeConflict(identifier, "node", kind, asdict(before), asdict(left) if left else None,
                                               asdict(right) if right else None, "选择删除或保留修改后的节点"))
            continue

        # Missing data without a deletion marker does not remove an existing node.
        left = left or before
        right = right or before
        values = _fields(before, replace(left, content_md=_logical_content(before, left)),
                         replace(right, content_md=_logical_content(before, right)),
                         ("title", "content_md", "parent_req_id"), identifier, conflicts)
        if "parent_req_id" not in values or "content_md" not in values:
            continue
        chosen_parent = values["parent_req_id"]
        metadata = parse_metadata(values["content_md"])
        if chosen_parent != before.parent_req_id or left.parent_req_id != chosen_parent or right.parent_req_id != chosen_parent:
            parent = root_title if chosen_parent is None else chosen_parent
            if "parent" in metadata and metadata["parent"] != parent:
                values["content_md"] = update_metadata(values["content_md"], parent=parent)
        merged[identifier] = replace(right, **values)
    return merged


def _group_order(nodes, merged):
    groups = defaultdict(list)
    for node in nodes.values():
        match = merged.get(node.req_id)
        if match is not None and match.parent_req_id == node.parent_req_id:
            groups[node.parent_req_id].append(node)
    return {parent: [node.req_id for node in sorted(siblings, key=lambda node: node.position)]
            for parent, siblings in groups.items()}


def _merge_existing_order(base, local, remote):
    positions = {identifier: index for index, identifier in enumerate(base)}
    alternatives = [[identifier for identifier in order if identifier in positions] for order in (local, remote)]
    changes = [order for order in alternatives if order != sorted(order, key=positions.get)]
    if not changes:
        return base
    if len(changes[0]) == len(base) and all(order == changes[0] for order in changes):
        return changes[0]
    ranks = [{identifier: index for index, identifier in enumerate(order)} for order in changes]

    def compare(a, b):
        before = positions[a] < positions[b]
        for rank in ranks:
            if a in rank and b in rank and (rank[a] < rank[b]) != before:
                return 1 if before else -1
        return -1 if before else 1

    ordered = sorted(base, key=cmp_to_key(compare))
    # Two independent reorderings can imply a cycle even if each input is a valid list.
    if any(compare(a, b) > 0 for a, b in combinations(ordered, 2)):
        raise CycleError("sibling order")
    return ordered


def _ordered_nodes(merged, base, local, remote, conflicts):
    """Merge sibling order as relative order, independent of additions and deletions."""
    baseline, left, right = (_group_order(version, merged) for version in (base, local, remote))
    groups = defaultdict(list)
    for node in merged.values():
        groups[node.parent_req_id].append(node.req_id)
    result = []
    for parent, siblings in groups.items():
        previous = baseline.get(parent, [])
        existing = set(previous)
        left_order, right_order = left.get(parent, []), right.get(parent, [])
        try:
            spine = _merge_existing_order(previous, left_order, right_order)
            order = TopologicalSorter({identifier: () for identifier in siblings})
            for a, b in zip(spine, spine[1:]):
                order.add(b, a)
            for sequence in (left_order, right_order):
                for a, b in zip(sequence, sequence[1:]):
                    if a not in existing or b not in existing:
                        order.add(b, a)
            ordered = tuple(order.static_order())
        except CycleError:
            conflicts.append(MergeConflict(parent, "sibling_order", "order", previous, left_order, right_order,
                                           "同组节点的排序相互冲突，调整一边顺序后重新预览"))
            continue
        result.extend(replace(merged[identifier], position=index) for index, identifier in enumerate(ordered))
    return tuple(result)


def merge_trees(base, local, remote, *, local_deleted=(), remote_deleted=()):
    """Compare node identity and content, then validate the proposed whole tree."""
    for field in ("source_url", "source_config_id", "source_node_id"):
        previous, current = getattr(base, field), getattr(remote, field)
        if previous is not None and current is not None and previous != current:
            raise ValueError("共同版本与当前图谱副本来自不同的树")
    base_nodes, local_nodes, remote_nodes = map(_by_id, (base, local, remote))
    local_deleted = _deletions(base_nodes, local_nodes, local_deleted, "本地")
    remote_deleted = _deletions(base_nodes, remote_nodes, remote_deleted, "图谱")
    conflicts = []
    root = _fields(base, local, remote, ("title", "content_md"), None, conflicts)
    merged = _merge_nodes(base_nodes, local_nodes, remote_nodes, local_deleted, remote_deleted,
                          root.get("title", remote.title), conflicts)
    if not conflicts and (local_deleted or remote_deleted):
        conflicts.extend(_reference_conflicts(merged, local_deleted | remote_deleted, (base_nodes, local_nodes, remote_nodes)))
    if conflicts:
        return MergePreview(None, tuple(conflicts))
    nodes = _ordered_nodes(merged, base_nodes, local_nodes, remote_nodes, conflicts)
    if conflicts:
        return MergePreview(None, tuple(conflicts))
    tree = replace(remote, **root, nodes=nodes)
    try:
        return MergePreview(replace(tree, nodes=validate_tree(tree)), ())
    except ValueError as error:
        message = f"{error}。核对父节点的移动与删除后重新预览"
        return MergePreview(None, (MergeConflict(None, "tree", "structure", None, None, None, message),))
