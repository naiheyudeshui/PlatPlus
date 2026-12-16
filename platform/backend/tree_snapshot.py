"""Validate a parent-first snapshot before applying a subtree paste."""
import json

from tree_model import tree_result


def validate_nodes(nodes):
    if not isinstance(nodes, list) or not nodes or len(nodes) > 5000:
        raise ValueError("复制子树需要 1 至 5000 个节点")
    seen = set()
    for index, row in enumerate(nodes):
        if not isinstance(row,dict) or set(row) != {"node_id","parent_id","title","content_md"}:
            raise ValueError("复制节点需要编号、上级、标题和正文")
        key,parent = row["node_id"],row["parent_id"]
        if not isinstance(key,str) or not key or key in seen or (index==0 and parent is not None) or (index>0 and (not isinstance(parent,str) or parent not in seen)):
            raise ValueError("复制内容必须有一个独立根和有效的节点顺序")
        if not isinstance(row["title"],str) or not isinstance(row["content_md"],str) or len(row["title"])>500 or len(row["content_md"])>200000:
            raise ValueError("节点标题或正文超过复制上限")
        seen.add(key)
    tree_result({"rows":nodes,"columns":["node_id","parent_id","title","content_md"]})
    if len(json.dumps(nodes,ensure_ascii=False).encode()) > 4*1048576:
        raise ValueError("子树内容超过 4 MB")
    return nodes
