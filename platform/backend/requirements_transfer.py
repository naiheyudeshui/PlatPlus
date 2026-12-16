"""Convert a lossless requirement tree to and from the workbench exchange package."""

from collections import defaultdict
from datetime import datetime, timezone

from requirements_core import RequirementNode, RequirementTree, validate_tree


ROOT_FIELDS = ('source_url', 'source_config_id', 'source_tree_name', 'source_node_id')


def to_bundle(tree, tree_id):
    root = {field: getattr(tree, field) for field in ROOT_FIELDS}
    root.update(id=tree_id, title=tree.title, content_md=tree.content_md)
    nodes = [dict(req_id=node.req_id, tree_id=tree_id, parent_id=node.parent_req_id,
                  position=node.position, title=node.title, content_md=node.content_md,
                  revision=1, source_node_id=node.source_node_id) for node in validate_tree(tree)]
    return {'schema': 'platplus.repository-bundle/v1',
            'plugins': {'study.requirements': {'trees': [root], 'nodes': nodes}, 'study.mindmap': {'nodes': []}},
            'configuration': {'interaction': {'enabled': False}}, 'references': []}


def from_bundle(bundle):
    section = bundle['plugins']['study.requirements']
    root, = section['trees']
    rows = sorted(section['nodes'], key=lambda row: (row.get('position') is None, row.get('position') or 0, row['req_id']))
    positions = defaultdict(int)
    nodes = []
    for row in rows:
        parent = row['parent_id']
        nodes.append(RequirementNode(row['req_id'], parent, positions[parent], row['title'], row['content_md'],
                                     row.get('source_node_id')))
        positions[parent] += 1
    tree = RequirementTree(root['title'], root.get('content_md') or '',
                           nodes=tuple(nodes), **{field: root.get(field) for field in ROOT_FIELDS})
    return RequirementTree(tree.title, tree.content_md, nodes=validate_tree(tree),
                           **{field: getattr(tree, field) for field in ROOT_FIELDS})


def bundle_snapshot(bundle, source):
    tree = from_bundle(bundle)
    root, = bundle['plugins']['study.requirements']['trees']
    root_key = '@' + root['id']
    nodes = [dict(node_id=root_key, parent_id=None, title=tree.title, content_md=tree.content_md)]
    revisions = {row['req_id']: row['revision'] for row in bundle['plugins']['study.requirements']['nodes']}
    nodes.extend(dict(node_id=node.req_id, req_id=node.req_id, parent_id=node.parent_req_id or root_key,
                      title=node.title, content_md=node.content_md, revision=revisions[node.req_id]) for node in tree.nodes)
    return dict(schema='platplus.requirements-snapshot/v1', root_node_id=root_key, source=source,
                generated_at=datetime.now(timezone.utc).isoformat(timespec='seconds'),
                tree={'config_id': root['id'], 'name': tree.title}, nodes=nodes)
