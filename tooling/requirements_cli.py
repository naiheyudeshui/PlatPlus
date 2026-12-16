"""Browse and maintain the requirements discussion documented in docs/requirements-migration.md."""

import argparse
import json
import sys
import urllib.error
import urllib.request
import uuid
from collections import defaultdict, deque
from pathlib import Path
from tempfile import NamedTemporaryFile

import yaml

from requirements_snapshot import DEFAULT_SERVER, ROOT, load_snapshot
from requirements_core import (NODE_ID, append_discussion, discussion_conclusion, metadata_references,
                               discussion_rounds, migrate_open_question, new_question, parse_metadata,
                               update_metadata, update_section, validate_discussion_entry)
from validate_requirements import QUESTION, check_requirements, format_errors
from requirements_transfer import bundle_snapshot
from requirements_workspace import commit, export_bundle, request


DEMO = ROOT / 'examples/repo-workbench/seed.json'
FIELDS = ('node_id', 'parent_id', 'title', 'content_md')


def write_copy(path, original, data):
    encoded = json.dumps(data, ensure_ascii=False, indent=2) + '\n'
    if path.read_bytes() != original:
        raise ValueError('工作副本已变化，请重新读取和预览')
    with NamedTemporaryFile(dir=path.parent, mode='w', encoding='utf-8', delete=False) as file:
        temporary = Path(file.name)
        file.write(encoded)
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


class Tree:
    def __init__(self, snapshot):
        self.snapshot = snapshot
        self.root = snapshot['root_node_id']
        self.by_id = {}
        self.by_node = {}
        self.metadata = {}
        self.children = defaultdict(list)
        for row in snapshot['nodes']:
            key = row['node_id']
            if key in self.by_node:
                raise ValueError(f'重复节点 {key}')
            self.by_node[key] = row
            self.children[row['parent_id']].append(key)
            if key == self.root:
                continue
            data = parse_metadata(row['content_md'])
            if data is None:
                raise ValueError(f"{row['title']} 缺少需求 YAML，先运行 check")
            req_id = data['req_id']
            if req_id in self.by_id:
                raise ValueError(f'重复需求编号 {req_id}，先运行 check')
            self.by_id[req_id] = key
            self.metadata[key] = data
        if set(self.by_node) != {key for key, _ in self.walk(self.root)}:
            raise ValueError('有节点无法从根访问，先运行 check 检查父级或环')

    def key(self, req_id):
        if req_id is None:
            return self.root
        if req_id not in self.by_id:
            raise ValueError(f'找不到 {req_id}')
        return self.by_id[req_id]

    def row(self, req_id):
        return self.by_node[self.key(req_id)]

    def walk(self, key, depth=None):
        seen = set()
        pending = deque([(key, 0)])
        while pending:
            key, level = pending.pop()
            if key in seen:
                raise ValueError(f'父子成环，重复访问 {key}')
            seen.add(key)
            yield key, level
            if depth is None or level < depth:
                pending.extend((child, level + 1) for child in reversed(self.children[key]))

    def describe(self, key, depth, *, body=False, latest=False):
        row = self.by_node[key]
        data = self.metadata.get(key)
        result = dict(node_id=key, title=row['title'], depth=depth)
        if data:
            result.update({field: data.get(field) for field in ('req_id', 'parent', 'node_type', 'status')})
        if data and data['node_type'] == 'QUESTION':
            content = row['content_md']
            if data['status'] == 'OPEN':
                content = migrate_open_question(content)
            if data['status'] == 'OPEN' or body or latest:
                rounds = discussion_rounds(content)
                if rounds:
                    current = rounds[-1]
                    result['round'] = current['number']
                    if data['status'] == 'OPEN':
                        result['waiting_for'] = 'review' if current['response'] else 'agent' if current['reply'] else 'user'
                    if latest:
                        result.update(latest_round=current, conclusion=discussion_conclusion(content))
        if body:
            result.update(metadata=data, content_md=row['content_md'])
        return result


def with_status(row, content):
    status = parse_metadata(content)['status']
    title = row['title'].split(' ', 1)[1]
    return {**row, 'status': status, 'title': f'{QUESTION[status]} {title}', 'content_md': content}


def validate_new_id(req_id, prefix):
    if len(req_id) > 80 or not req_id.startswith(prefix) or not NODE_ID.fullmatch(req_id):
        raise ValueError(f'请使用新的 {prefix} 编号')


def owner(tree, row, target=None):
    if target:
        parent = tree.row(target)
        if tree.metadata[parent['node_id']]['node_type'] not in ('FEATURE', 'STORY'):
            raise ValueError('结论归属需要 REQ-* 需求编号')
        return parent
    key = row['parent_id']
    while key and key != tree.root:
        parent = tree.by_node[key]
        if tree.metadata[key]['node_type'] in ('FEATURE', 'STORY'):
            return parent
        key = parent['parent_id']
    raise ValueError('该问题上方没有需求，请先明确结论归属')


def new_child(tree, parent, req_id, title, content):
    metadata = parse_metadata(content)
    row = dict(node_id='draft:' + req_id, parent_id=parent['node_id'], title=title, content_md=content,
               req_id=req_id, node_type=metadata['node_type'], status=metadata['status'])
    if req_id in tree.by_id:
        existing = tree.row(req_id)
        if any(existing[field] != row[field] for field in ('title', 'parent_id', 'content_md')):
            raise ValueError(f'{req_id} 已存在且内容不同，请检查后再试')
        return []
    return [('child', parent, row)]


def finish(row, category, target=''):
    content = update_metadata(row['content_md'], status='CLOSED', disposition=category, target_req=target)
    return ('content', row, with_status(row, content))


def plan(tree, args):
    row = tree.row(args.req_id)
    content = row['content_md']
    data = tree.metadata[row['node_id']]
    command = args.command
    if command == 'summary':
        if data['node_type'] not in ('FEATURE', 'STORY'):
            raise ValueError('summary 需要 REQ-* 需求编号')
        updated = update_section(content, '## 当前总结', input_text(args))
        return [('content', row, {**row, 'content_md': updated})]
    if command == 'ask':
        validate_new_id(args.new_id, 'Q-')
        if args.new_id == args.req_id:
            raise ValueError('子问题需要新编号')
        prompt = input_text(args)
        check_prompt(tree, row, args.new_id, prompt)
        title = new_title('[待定]', args)
        return new_child(tree, row, args.new_id, title, new_question(args.new_id, args.req_id, prompt))
    if data['node_type'] != 'QUESTION':
        raise ValueError('这个命令需要 Q-* 问题编号')
    if command in ('reply', 'respond', 'next', 'resolve'):
        content = migrate_open_question(content)
        text = input_text(args)
        if command == 'next' and any(' '.join(item['question'].split()) == ' '.join(text.split())
                                     for item in discussion_rounds(content)):
            raise ValueError('已有这一轮问题，请写出仍待决定的具体分歧')
        section = {'reply': 'reply', 'respond': 'response', 'next': 'next', 'resolve': 'conclusion'}[command]
        updated = append_discussion(content, section, text, args.round)
        return [('content', row, with_status(row, updated))]
    if command == 'settle':
        return plan_settle(tree, row, args)
    if command == 'delete':
        return plan_delete(tree, row, data)
    if data['status'] != 'RESOLVED' or not discussion_conclusion(content):
        raise ValueError('请先核对用户明确决定，并用 resolve 记录结论')
    if command == 'split':
        validate_new_id(args.new_id, 'REQ-')
        parent = owner(tree, row, args.target)
        parent_id = tree.metadata[parent['node_id']]['req_id']
        acceptance = args.acceptance.strip()
        if not acceptance:
            raise ValueError('子需求需要一条可独立检查的验收条件')
        metadata = dict(req_id=args.new_id, node_type='STORY', status='DRAFT', parent=parent_id,
                        origin_question=args.req_id, acceptance=[acceptance])
        title = new_title('[DRAFT]', args)
        body = ('```yaml\n' + yaml.safe_dump(metadata, allow_unicode=True, sort_keys=False) + '```\n\n'
                + '## 需求\n\n' + input_text(args, sectioned=True) + '\n\n## 来源结论\n\n'
                + discussion_conclusion(content) + '\n')
        return new_child(tree, parent, args.new_id, title, body) + [finish(row, 'promoted', args.new_id)]
    return plan_close(tree, row, disposition=args.as_, target=args.target)


def plan_close(tree, row, *, disposition, target):
    target = target or ''
    if disposition == 'absorbed':
        parent = owner(tree, row, target)
        target = tree.metadata[parent['node_id']]['req_id']
        req_id = tree.metadata[row['node_id']]['req_id']
        marker = f'### {req_id}\n'
        content = parent['content_md']
        note = marker + '\n' + discussion_conclusion(row['content_md'])
        if marker in content and note not in content:
            raise ValueError(f'{target} 中已有不同的回收文字，请核对后再处理')
        update = [] if marker in content else [('content', parent, {**parent, 'content_md':
                  update_section(content, '## 已回收的问题', note, append=True)})]
        return update + [finish(row, disposition, target)]
    if bool(target) != (disposition == 'duplicate'):
        raise ValueError('duplicate 需要 --target，其他方式从父需求或子问题确定去向')
    return [finish(row, disposition, target)]


def plan_settle(tree, row, args):
    """Record an explicit decision and absorb it with one save per changed node."""
    content = row['content_md']
    status = parse_metadata(content)['status']
    if status == 'OPEN':
        content = migrate_open_question(content)
    elif status != 'RESOLVED':
        raise ValueError('问题已回收，请查看现有结论')
    rounds = discussion_rounds(content)
    if not rounds:
        raise ValueError('此问题沿用旧格式，请先按历史问题流程处理')
    latest = rounds[-1]
    if latest['number'] != args.round:
        raise ValueError('讨论轮次已变化，请重新打开问题')
    if args.user_reply is not None:
        reply = validate_discussion_entry(args.user_reply)
        if latest['reply'] and latest['reply'] != reply:
            raise ValueError('已有不同的用户回复，请核对后再回收')
        if not latest['reply']:
            content = append_discussion(content, 'reply', reply, args.round)
    elif not latest['reply']:
        raise ValueError('请先核对用户的明确答复，聊天中的原话可用 --user-reply 一同保存')
    response = input_text(args)
    if latest['response'] and latest['response'] != response:
        raise ValueError('已有不同的 Agent 回复，请核对后再回收')
    conclusion = validate_discussion_entry(args.conclusion)
    if status == 'OPEN':
        if not latest['response']:
            content = append_discussion(content, 'response', response, args.round)
        content = append_discussion(content, 'conclusion', conclusion, args.round)
    elif discussion_conclusion(content) != conclusion:
        raise ValueError('已有不同结论，请核对后再回收')
    resolved = with_status(row, content)
    *updates, (_, _, closed) = plan_close(tree, resolved, disposition='absorbed', target=args.target)
    return updates + [('content', row, closed)]


def check_prompt(tree, row, new_id, prompt):
    key = row['node_id']
    candidates = list(tree.children[key])
    while key != tree.root:
        candidates.append(key)
        key = tree.by_node[key]['parent_id']
    normalized = ' '.join(prompt.split())
    for key in candidates:
        body = tree.by_node[key]['content_md']
        data = tree.metadata[key]
        if data['node_type'] != 'QUESTION' or data['req_id'] == new_id:
            continue
        rounds = discussion_rounds(body, data)
        if any(' '.join(item['question'].split()) == normalized for item in rounds):
            raise ValueError(f"同一问题已经存在：{data['req_id']}")


def plan_delete(tree, row, data):
    key, req_id = row['node_id'], data['req_id']
    if data['status'] != 'CLOSED' or tree.children[key]:
        raise ValueError('只能删除已回收且没有子节点的问题')
    for other, oid in tree.by_id.items():
        if other == req_id:
            continue
        meta = tree.metadata[oid]
        if metadata_references(meta, req_id):
            raise ValueError(f'{other} 仍引用 {req_id}')
    return [('delete', row, None)]


def new_title(prefix, args):
    if not args.title.strip():
        raise ValueError('请填写新节点的标题')
    return f'{prefix} {args.new_id} {args.title.strip()}'


def input_text(args, *, sectioned=False):
    text = args.text_file.read_text(encoding='utf-8-sig') if args.text_file else args.text
    if sectioned and text.strip():
        return text.strip()
    return validate_discussion_entry(text)


def planned_snapshot(tree, changes):
    rows = dict(tree.by_node)
    for operation, before, after in changes:
        if operation == 'delete':
            del rows[before['node_id']]
        else:
            rows[after['node_id']] = after
    return {**tree.snapshot, 'nodes': list(rows.values())}


def post(path, payload, *, server):
    request = urllib.request.Request(server + '/api/plugin/config/' + path,
                                     data=json.dumps(payload).encode('utf-8'),
                                     headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise ValueError(f'{path} HTTP {error.code}：{error.read().decode("utf-8", "replace")[:500]}') from error


def apply_live(tree, changes):
    server = tree.snapshot['source']
    config = tree.snapshot['tree']
    baseline = {key: {field: row[field] for field in FIELDS} for key, row in tree.by_node.items()}
    applied = []
    version = None
    for operation, before, after in changes:
        try:
            args = dict(plugin_id='study.node-tree', module_id='trees',
                        config_id=config['config_id'], node_id=before['node_id'])
            if version is None:
                current = post('tree-read', args, server=server)
                if any(current['node'][field] != before[field] for field in FIELDS):
                    raise ValueError('目标已变化，请重新读取和预览')
                fresh = load_snapshot(server, config['config_id'], tree.root, config['name'])
                if {row['node_id']: {field: row[field] for field in FIELDS} for row in fresh['nodes']} != baseline:
                    raise ValueError('图谱在预览后有变化，请重新读取和预览')
                version = current['version'].split('.')[-1]
            payload = dict(args, operation=operation, version=version, request_id=str(uuid.uuid4()))
            payload.update({'delete_mode': 'self'} if after is None else
                           {field: after[field] for field in ('title', 'content_md')})
            receipt = post('tree-save', payload, server=server)
            saved = receipt['node']
            # The suffix describes the whole tree after this transaction, independent of its node.
            # Legacy or incomplete receipts fall back to rereading before the next write.
            updated_version = receipt.get('version') or ''
            token = updated_version.partition('.')[2] if isinstance(updated_version, str) else ''
            version = token if len(token) == 64 and all(c in '0123456789abcdef' for c in token) else None
            applied.append(f"{operation} {saved['node_id']}")
            if operation == 'delete':
                del baseline[before['node_id']]
            else:
                expected = {field: after[field] for field in FIELDS}
                if operation == 'child':
                    expected['node_id'] = saved['node_id']
                if any(saved[field] != expected[field] for field in FIELDS):
                    raise ValueError('服务器保存结果有变化，请重新读取')
                baseline[saved['node_id']] = expected
        except (ValueError, OSError) as error:
            done = '、'.join(applied) or '无已确认步骤'
            raise ValueError(f'{error}。已应用：{done}。重新读取后可续办，先核对服务器上的记录。') from error
    try:
        verified = load_snapshot(server, config['config_id'], tree.root, config['name'])
    except (OSError, ValueError) as error:
        raise ValueError(f'服务器已确认保存 {"、".join(applied)}，回读失败：{error}。请先核对当前记录。') from error
    keys = {row['node_id']: {field: row[field] for field in FIELDS} for row in verified['nodes']}
    if keys != baseline:
        raise ValueError('已提交，但回读发现图谱有并发修改，请查看当前记录')
    return applied


def apply_workspace(server, bundle, changes):
    roots = bundle['plugins']['study.requirements']['trees']
    old_rows = {row['req_id']: row for row in bundle['plugins']['study.requirements']['nodes']}
    updates, choices = [], {}
    for operation, before, after in changes:
        if operation == 'delete':
            raise ValueError('本地工作区保留讨论历史，请使用需求管理处理单条记录')
        identifier = parse_metadata(after['content_md'])['req_id']
        if operation == 'child':
            row = dict(req_id=identifier, tree_id=roots[0]['id'], parent_id=before.get('req_id'), revision=1)
        else:
            row = old_rows[identifier]
            if all(row[field] == after[field] for field in ('title', 'content_md')):
                continue
            choices[identifier] = 'incoming'
        updates.append({**row, 'title': after['title'], 'content_md': after['content_md']})
    if not updates:
        return []
    patch = {'schema': bundle['schema'], 'plugins': {'study.requirements': {'trees': roots, 'nodes': updates},
            'study.mindmap': {'nodes': []}}, 'configuration': bundle['configuration'], 'references': []}
    expected = {key: old_rows[key]['revision'] for key in choices}
    payload = {'bundle': patch, 'applyConfiguration': False, 'choices': {'nodes': choices},
               'expectedRevisions': expected, 'newRequirements': [row['req_id'] for row in updates if row['req_id'] not in choices]}
    preview = request(server, '/api/repository-bundles/preview', payload)
    if preview['conflicts']:
        raise ValueError(f"工作区有冲突，请重新读取：{preview['conflicts']}")
    receipt = commit(server, payload, preview)
    return [receipt['requestId']]


def parser_for_cli():
    parser = argparse.ArgumentParser(description='读取、检查和续办需求讨论。写入命令默认预览。')
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--live', action='store_true', help='使用 AGENTS.md 指定的服务端图谱')
    source.add_argument('--file', type=Path, help='读取或编辑指定的独立工作副本')
    source.add_argument('--workbench', metavar='URL', help='读取或编辑正在运行的本机仓库管理平台')
    parser.add_argument('--tree', help='指定 --workbench 的需求树，省略时取默认需求树')
    parser.add_argument('--server', help='覆盖 --live 的服务端地址，读取和保存均使用这个地址')
    commands = parser.add_subparsers(dest='command', required=True)
    listing = commands.add_parser('list', help='递归列标题、编号和阶段')
    listing.add_argument('req_id', nargs='?')
    listing.add_argument('--depth', type=int, help='限制展开层数')
    listing.add_argument('--pending', action='store_true', help='只列尚未回收的问题')
    listing.add_argument('--body', action='store_true', help='同时读取各节点正文和 YAML')
    show = commands.add_parser('show', help='按需求编号读取正文和解析后的状态')
    show.add_argument('req_id')
    show.add_argument('--latest', action='store_true', help='仅返回问题最新一轮和结论')
    commands.add_parser('check', help='批量检查格式，并校验父子、依赖和回收关系')
    descriptions = {
        'ask': '在已有节点下新增一个独立问题', 'reply': '记录用户原话', 'respond': '记录 Agent 的本轮答复',
        'next': '在同一问题继续下一轮', 'resolve': '记录用户明确确认的结论',
        'close': '把已答问题回收至需求、子问题或归档', 'split': '把已确认且可独立验收的范围拆成子需求',
        'delete': '备份并删除已回收、无引用的叶子问题',
        'summary': '更新需求的「当前总结」',
        'settle': '明确答复后一次记录 Agent 回复、结论，并回收到已有需求',
    }
    for name, description in descriptions.items():
        command = commands.add_parser(name, help=description)
        command.add_argument('req_id')
        command.add_argument('--apply', action='store_true', help='提交预览所示操作')
        if name in ('reply', 'respond', 'next', 'resolve', 'settle'):
            command.add_argument('--round', type=int, required=True)
        if name in ('ask', 'split'):
            command.add_argument('new_id')
            command.add_argument('--title', required=True)
        if name in ('ask', 'split', 'reply', 'respond', 'next', 'resolve', 'settle', 'summary'):
            text = command.add_mutually_exclusive_group(required=True)
            text.add_argument('--text')
            text.add_argument('--text-file', type=Path)
        if name == 'split':
            command.add_argument('--acceptance', required=True)
            command.add_argument('--target', help='指定子需求的父需求，省略时取问题上方最近的需求')
        if name == 'settle':
            command.add_argument('--conclusion', required=True, help='用户已经明确同意的内容及适用条件')
            command.add_argument('--user-reply', help='用户在聊天中的原话，已在图谱填写时可省略')
            command.add_argument('--target', help='结论归属的已有需求，省略时取问题上方最近的需求')
        if name == 'close':
            command.add_argument('--as', dest='as_', required=True,
                                 choices=('absorbed', 'duplicate', 'rejected', 'deferred', 'follow-up'))
            command.add_argument('--target')
        if name == 'delete':
            command.add_argument('--archive', type=Path, required=True, help='保存完整问题的备份文件')
    return parser


def main():
    parser = parser_for_cli()
    args = parser.parse_args()
    try:
        if args.server and not args.live:
            raise ValueError('--server 需要和 --live 一起使用')
        if args.tree and not args.workbench:
            raise ValueError('--tree 需要和 --workbench 一起使用')
        if args.file and args.file.resolve() == DEMO.resolve():
            raise ValueError('编辑时请选择独立工作副本')
        original = args.file.read_bytes() if args.file else None
        bundle = export_bundle(args.workbench, args.tree) if args.workbench else None
        if args.live:
            snapshot = load_snapshot(args.server or DEFAULT_SERVER)
        elif bundle:
            snapshot = bundle_snapshot(bundle, args.workbench)
        elif original is not None:
            snapshot = json.loads(original)
        else:
            snapshot = bundle_snapshot(json.loads(DEMO.read_bytes()), 'public-example')
        source = ('workbench' if args.workbench else 'live' if args.live else
                  'working-copy' if args.file else 'public-example')
        metadata = dict(source=source, timestamp=snapshot['generated_at'])
        if args.command == 'check':
            errors = format_errors(ROOT, snapshot)
            if not errors:
                try:
                    check_requirements(ROOT, snapshot)
                except (TypeError, ValueError, KeyError) as error:
                    errors.append(str(error))
            print(json.dumps({**metadata, 'ok': not errors, 'errors': errors}, ensure_ascii=False, indent=2))
            return int(bool(errors))
        tree = Tree(snapshot)
        if args.command == 'list':
            if args.depth is not None and args.depth < 0:
                raise ValueError('--depth 需要非负整数')
            rows = []
            for key, depth in tree.walk(tree.key(args.req_id), args.depth):
                data = tree.metadata.get(key, {})
                if not args.pending or data.get('node_type') == 'QUESTION' and data['status'] != 'CLOSED':
                    rows.append(tree.describe(key, depth, body=args.body))
            result = {**metadata, 'nodes': rows}
        elif args.command == 'show':
            if args.latest and tree.metadata[tree.key(args.req_id)]['node_type'] != 'QUESTION':
                raise ValueError('--latest 需要 Q-* 问题编号')
            result = {**metadata, **tree.describe(tree.key(args.req_id), 0, body=not args.latest, latest=args.latest)}
        else:
            check_requirements(ROOT, snapshot)
            changes = plan(tree, args)
            for _, _, after in changes:
                if after and (not after['title'].strip() or len(after['title']) > 500 or len(after['content_md']) > 200000):
                    raise ValueError('标题需要 1 至 500 字，正文最多 200000 字')
            candidate = planned_snapshot(tree, changes)
            check_requirements(ROOT, candidate)
            result = {**metadata, 'applied': args.apply, 'changes': [
                {'operation': op, 'before': before if op != 'child' else before['title'], 'after': after}
                for op, before, after in changes]}
            if args.apply:
                if not args.live and not args.workbench and args.file is None:
                    raise ValueError('请选择 --workbench 或使用 --file 指向独立工作副本')
                if args.workbench and args.command == 'delete':
                    raise ValueError('本地工作区保留讨论历史，请使用需求管理处理单条记录')
                if args.command == 'delete':
                    with args.archive.open('x', encoding='utf-8') as archive:
                        record = {**metadata, 'origin': snapshot['source'], 'tree': snapshot['tree'],
                                  'node': tree.row(args.req_id)}
                        json.dump(record, archive, ensure_ascii=False, indent=2)
                if args.live:
                    result['receipts'] = apply_live(tree, changes)
                elif args.workbench:
                    result['receipts'] = apply_workspace(args.workbench, bundle, changes)
                else:
                    write_copy(args.file, original, candidate)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    sys.exit(main())
