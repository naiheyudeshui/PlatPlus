"""Export a read-only requirements snapshot from the Study Knowledge Base server.

The snapshot is for offline reading and for agents whose environment cannot reach
the server. It is not the editable source of truth; the server remains authoritative.
"""
import argparse
import json
import sys
from collections import defaultdict, deque
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "platform/backend"))
from requirements_core import parse_metadata

DEFAULT_SERVER = "http://10.0.0.117:18033"
DEFAULT_CONFIG = "87fa3b5313e95db89a28099253052d69"
DEFAULT_PARENT = "nb4f694da4dcf49fe97730c2fe22b4a1b"
DEFAULT_TREE = "鸭嘴兽计划"


def get_json(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return json.loads(response.read().decode("utf-8"))


def select_subtree(rows, root_id):
    by_id = {row["node_id"]: row for row in rows}
    if len(by_id) != len(rows):
        raise ValueError("图谱返回了重复 node_id")
    if root_id not in by_id:
        raise ValueError(f"树中找不到快照根节点 {root_id}")
    children = defaultdict(list)
    for row in rows:
        children[row.get("parent_id")].append(row["node_id"])
    queue, seen = deque([root_id]), set()
    selected = []
    while queue:
        node_id = queue.popleft()
        if node_id in seen:
            raise ValueError(f"树中存在父子环，重复访问 {node_id}")
        seen.add(node_id)
        selected.append(by_id[node_id])
        queue.extend(children[node_id])
    return selected


def load_snapshot(server=DEFAULT_SERVER, config_id=DEFAULT_CONFIG, root_id=DEFAULT_PARENT, tree_name=DEFAULT_TREE):
    tree = get_json(f"{server.rstrip('/')}/api/study/tree?config_id={config_id}")
    nodes = []
    for row in select_subtree(tree["rows"], root_id):
        nodes.append({key: row[key] for key in ("node_id", "parent_id", "title", "content_md")})
    china_time = timezone(timedelta(hours=8))
    return {
        "schema": "platplus.requirements-snapshot/v1",
        "generated_at": datetime.now(china_time).isoformat(timespec="seconds"),
        "source": server.rstrip("/"),
        "tree": {"name": tree_name, "config_id": config_id},
        "root_node_id": root_id,
        "nodes": nodes,
    }


def main():
    parser = argparse.ArgumentParser(description="Export a read-only requirements snapshot")
    parser.add_argument("--server", default=DEFAULT_SERVER)
    parser.add_argument("--config-id", default=DEFAULT_CONFIG)
    parser.add_argument("--parent-id", default=DEFAULT_PARENT)
    parser.add_argument("--tree-name", default=DEFAULT_TREE)
    parser.add_argument("--out", type=Path, default=ROOT / "data/requirements-archive/latest")
    args = parser.parse_args()

    try:
        snapshot = load_snapshot(args.server, args.config_id, args.parent_id, args.tree_name)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    index = []
    seen_ids = set()
    for row in snapshot["nodes"]:
        content = row.get("content_md") or ""
        try:
            metadata = parse_metadata(content) or {}
            req_id = metadata.get("req_id", "")
            if req_id and req_id in seen_ids:
                raise ValueError(f"重复 req_id：{req_id}")
        except ValueError as exc:
            parser.exit(1, f"{row['title']} ({row['node_id']})：{exc}\n")
        if req_id:
            seen_ids.add(req_id)
        row.update(req_id=req_id, node_type=metadata.get("node_type", ""), status=metadata.get("status", ""), content_md=content)
        if req_id:
            index.append({key: row[key] for key in ("req_id", "node_id", "title", "node_type", "status")})

    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "snapshot.json").write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
    (args.out / "index.json").write_text(
        json.dumps(
            {
                "schema": "platplus.requirements-index/v1",
                "generated_at": snapshot["generated_at"],
                "source": snapshot["source"],
                "tree": snapshot["tree"],
                "nodes": index,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"snapshot written: {args.out / 'snapshot.json'} ({len(snapshot['nodes'])} nodes, {snapshot['generated_at']})")


if __name__ == "__main__":
    main()
