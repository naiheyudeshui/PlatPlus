"""Tree traversal for plugin records. Callers own data access and business rules."""


def descendants(rows, *, parent_id=None, key="id"):
    """Yield children and their descendants in preorder, keeping the input sibling order.

    The parent itself is excluded and may be absent from filtered rows. With no
    parent, traversal starts at the top-level records of the supplied forest.
    """
    children = {}
    for row in rows:
        children.setdefault(row["parent_id"], []).append(row)
    seen = {parent_id}
    pending = list(reversed(children.get(parent_id, ())))
    while pending:
        row = pending.pop()
        identifier = row[key]
        if identifier in seen:
            raise ValueError("节点编号重复或父子关系存在循环")
        seen.add(identifier)
        yield row
        pending.extend(reversed(children.get(identifier, ())))


def validate_move(node_id, parent_id, parent_of, *, cycle_message):
    """Check the proposed parent chain. The plugin looks up and validates each ancestor."""
    seen = set()
    while parent_id is not None:
        if parent_id == node_id:
            raise ValueError(cycle_message)
        if parent_id in seen:
            raise ValueError("目标节点的父子关系已存在循环")
        seen.add(parent_id)
        parent_id = parent_of(parent_id)
