"""Check the requirement tree and its repository references (REQ-SPEC-001)."""

import json
import sys
from graphlib import CycleError, TopologicalSorter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if __name__ == '__main__':
    sys.path.insert(0, str(ROOT / 'platform/backend'))
from requirements_core import NODE_ID, discussion_rounds, parse_metadata, tree_from_snapshot, validate_tree
from requirements_transfer import bundle_snapshot


DOMAINS = ('REQ-SPEC-001', 'REQ-REPO-001', 'REQ-DEV-001', 'REQ-HELP-001')
PREFIXES = {
    'OPEN': '[待定]', 'DRAFT': '[DRAFT]', 'ACCEPTED': '[已确认]',
    'IN_PROGRESS': '[实施中]', 'IMPLEMENTED': '[待验证]', 'VERIFIED': '[已验证]',
    'BLOCKED': '[阻塞]', 'DEFERRED': '[暂缓]',
}
QUESTION = {'OPEN': '[待定]', 'RESOLVED': '[已答]', 'CLOSED': '[已回收]'}
DISCUSSION = {'OPEN': '[待定]', 'CLOSED': '[已总结]'}
REF_FIELDS = ('code_refs', 'test_refs', 'help_refs', 'decision_refs')
DISPOSITIONS = {'absorbed', 'promoted', 'rejected', 'deferred', 'duplicate', 'follow-up'}


def check_node(root, title, content):
    data = parse_metadata(content)
    if data is None:
        raise ValueError('缺少需求 YAML')
    req_id, node_type, status = data['req_id'], data.get('node_type'), data.get('status')
    if not isinstance(node_type, str):
        raise ValueError('需要有效的 node_type')
    kind = {'QUESTION': 'Q-', 'DISCUSSION': 'DISCUSS-', 'FEATURE': 'REQ-', 'STORY': 'REQ-'}.get(node_type)
    if kind is None or not req_id.startswith(kind) or (kind != 'DISCUSS-' and not NODE_ID.fullmatch(req_id)):
        raise ValueError(f'编号 {req_id} 与节点类型 {node_type!r} 不一致')
    prefixes = {'QUESTION': QUESTION, 'DISCUSSION': DISCUSSION}.get(node_type, PREFIXES)
    if not isinstance(status, str) or status not in prefixes or not title.startswith(prefixes[status] + ' '):
        raise ValueError(f'标题前缀与状态 {status!r} 不一致')
    for field in REF_FIELDS:
        for reference in string_list(data, field):
            check_reference(root, req_id, field, reference)
    if status == 'VERIFIED' and not data.get('test_refs'):
        raise ValueError('VERIFIED 需要 test_refs 作为验收依据')
    discussion_rounds(content, data)
    return data


def format_errors(root, snapshot):
    """Report independently fixable node defects in one pass, even if some YAML is invalid."""
    errors = []
    ids = set()
    for row in snapshot['nodes']:
        if row['node_id'] == snapshot['root_node_id']:
            continue
        try:
            req_id = check_node(root, row['title'], row['content_md'])['req_id']
            if req_id in ids:
                raise ValueError(f'重复 req_id：{req_id}')
            ids.add(req_id)
        except (TypeError, ValueError) as error:
            errors.append(f"{row['title']} ({row['node_id']})：{error}")
    return errors


def check_requirements(root, snapshot, index=None):
    """Return the checked node count. An invalid draft is reported with its req_id."""
    nodes = validate_tree(tree_from_snapshot(snapshot))
    nodes_by_id = {node.req_id: node for node in nodes}
    metadata = {node.req_id: parse_metadata(node.content_md) for node in nodes}
    missing = set(DOMAINS) - metadata.keys() if index is not None else set()
    if missing:
        raise ValueError(f'缺少主需求 {", ".join(sorted(missing))}')
    indexed = check_index(snapshot, index, metadata) if index is not None else None

    dependencies, duplicates, split_from = {}, {}, {}
    parents_with_questions = {node.parent_req_id for node in nodes if metadata[node.req_id]['node_type'] == 'QUESTION'}
    for node in nodes:
        req_id = node.req_id
        data = metadata[req_id]
        try:
            check_node(root, node.title, node.content_md)
        except (TypeError, ValueError) as error:
            raise ValueError(f'{req_id}：{error}') from error
        node_type, status = data['node_type'], data['status']
        if indexed is not None:
            expected = dict(req_id=req_id, node_id=node.source_node_id, node_type=node_type, title=node.title, status=status)
            if any(source != expected for source in indexed[req_id]):
                raise ValueError(f'{req_id}：索引或快照摘要与正文不一致')
        if node.parent_req_id is not None and data.get('parent') != node.parent_req_id:
            raise ValueError(f'{req_id}：YAML parent 与树中的父节点不一致')
        dependencies[req_id] = check_ids(data, 'depends_on', metadata)
        related = check_ids(data, 'related_reqs', metadata)
        if node_type == 'QUESTION' and status in ('OPEN', 'RESOLVED'):
            parent = node.parent_req_id
            while parent is not None and metadata[parent].get('node_type') == 'QUESTION':
                parent = nodes_by_id[parent].parent_req_id
            if parent is not None and metadata[parent].get('node_type') in ('FEATURE', 'STORY'):
                related = [*related, parent]
            for target in sorted(set(related)):
                if metadata[target]['status'] != 'OPEN':
                    raise ValueError(f'{target}：{req_id} 仍待处理，需求须保持 OPEN')
        if node_type == 'QUESTION' and status == 'CLOSED' and data.get('discussion_format') == 'rounds/v1':
            disposition, target = data.get('disposition'), data.get('target_req')
            if not isinstance(disposition, str) or disposition not in DISPOSITIONS:
                raise ValueError(f'{req_id}：请填写有效的回收方式 disposition')
            if disposition in {'absorbed', 'promoted', 'duplicate'}:
                if not isinstance(target, str) or target not in metadata or target == req_id:
                    raise ValueError(f'{req_id}：回收目标缺失、无效或指向自己')
                if disposition == 'duplicate':
                    duplicates[req_id] = [target]
                elif metadata[target]['node_type'] not in ('FEATURE', 'STORY'):
                    raise ValueError(f'{req_id}：回收目标必须是需求')
                elif disposition == 'promoted' and metadata[target].get('origin_question') != req_id:
                    raise ValueError(f'{req_id}：拆分后的需求须指回来源问题')
            if disposition == 'follow-up' and req_id not in parents_with_questions:
                raise ValueError(f'{req_id}：follow-up 须有后续子问题')
        if 'origin_question' in data:
            origin = data['origin_question']
            if node_type not in ('FEATURE', 'STORY') or not isinstance(origin, str) or \
                    metadata.get(origin, {}).get('node_type') != 'QUESTION':
                raise ValueError(f'{req_id}：origin_question 应由需求指向已有问题')
            # A staged split can leave the question resolved until the second write succeeds.
            source = metadata[origin]
            if source['status'] not in ('RESOLVED', 'CLOSED'):
                raise ValueError(f'{req_id}：拆分来源需要已确认的结论')
            if origin in split_from:
                raise ValueError(f'{origin} 已拆分出 {split_from[origin]}，请核对该需求再续办')
            split_from[origin] = req_id
            if source['status'] == 'CLOSED' and (source.get('disposition'), source.get('target_req')) != ('promoted', req_id):
                raise ValueError(f'{req_id}：已回收的来源问题须指回本需求')
    for graph, label in ((dependencies, '需求依赖'), (duplicates, '重复问题指向')):
        try:
            tuple(TopologicalSorter(graph).static_order())
        except CycleError as exc:
            raise ValueError(f'{label}成环：{" → ".join(exc.args[1])}') from exc
    return len(nodes)


def check_index(snapshot, index, metadata):
    for key in ('generated_at', 'source', 'tree'):
        if index.get(key) != snapshot.get(key):
            raise ValueError(f'需求索引的 {key} 与快照不一致')
    if index.get('schema') != 'platplus.requirements-index/v1':
        raise ValueError('需要 platplus.requirements-index/v1 需求索引')
    index_rows = {row['req_id']: row for row in index['nodes']}
    if len(index_rows) != len(index['nodes']):
        raise ValueError('索引有重复需求')
    if index_rows.keys() != metadata.keys():
        raise ValueError('索引中的需求编号与快照不一致')
    fields = ('req_id', 'node_id', 'node_type', 'title', 'status')
    return {row['req_id']: ({key: index_rows[row['req_id']].get(key) for key in fields}, {key: row.get(key) for key in fields})
            for row in snapshot['nodes'] if row['node_id'] != snapshot['root_node_id']}


def string_list(metadata, field):
    values = metadata.get(field, [])
    if not isinstance(values, list) or any(not isinstance(item, str) or not item.strip() for item in values):
        raise ValueError(f'{metadata["req_id"]}：{field} 需要字符串列表')
    return values


def check_ids(metadata, field, available):
    ids = string_list(metadata, field)
    if missing := sorted(set(ids) - available.keys()):
        raise ValueError(f'{metadata["req_id"]}：{field} 找不到 {", ".join(missing)}')
    return ids


def check_reference(root, req_id, field, reference):
    path = root / reference.partition('#')[0]
    if not path.resolve().is_relative_to(root.resolve()) or not path.is_file():
        raise ValueError(f'{req_id}：{field} 找不到仓库内文件 {reference}')


def check_snapshot(root):
    bundle = json.loads((root / 'examples/repo-workbench/seed.json').read_bytes())
    snapshot = bundle_snapshot(bundle, 'public-example')
    return check_requirements(root, snapshot)


if __name__ == '__main__':
    try:
        count = check_snapshot(ROOT)
    except (OSError, TypeError, KeyError, ValueError) as error:
        sys.exit(str(error))
    print(f'OK: {count} requirement, discussion and question nodes')
