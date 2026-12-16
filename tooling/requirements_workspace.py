"""Preview, import and export a requirement tree through the running local workbench."""

import argparse
import json
import uuid
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

from requirements_sync import read_tree
from requirements_markdown import export_markdown
from requirements_transfer import from_bundle, to_bundle


def request(server, path, payload=None):
    url = urlsplit(server)
    if url.scheme != 'http' or url.hostname not in ('localhost', '127.0.0.1', '::1') or url.username or url.password:
        raise ValueError('请选择本机仓库管理平台，例如 http://127.0.0.1:18843')
    headers = {}
    if payload is not None:
        headers['Content-Type'] = 'application/json'
    query = Request(server.rstrip('/') + path, headers=headers,
                    data=json.dumps(payload, ensure_ascii=False).encode('utf-8') if payload is not None else None)
    try:
        with urlopen(query, timeout=30) as response:
            return json.load(response)
    except HTTPError as error:
        detail = json.load(error)
        raise ValueError(f'HTTP {error.code}：{detail.get("detail") or detail.get("error")}') from error


def export_bundle(server, tree_id):
    if tree_id is None:
        trees = request(server, '/api/v2/call', {'plugin': 'study.requirements', 'function': 'tree.list'})['value']['trees']
        if not trees:
            raise ValueError('工作区还没有需求树')
        tree_id = trees[0]['id']
    return request(server, '/api/repository-bundles/export?' + urlencode({'tree': tree_id}))


def transfer(server, bundle, *, apply=False, choices=None):
    payload = {'bundle': bundle, 'applyConfiguration': False}
    if choices:
        payload['choices'] = choices
    preview = request(server, '/api/repository-bundles/preview', payload)
    if apply and not preview['conflicts']:
        return commit(server, payload, preview)
    return preview


def commit(server, payload, preview):
    return request(server, '/api/repository-bundles/import',
                   {**payload, 'previewToken': preview['previewToken'], 'requestId': 'requirements-' + uuid.uuid4().hex})


def main():
    parser = argparse.ArgumentParser(description='用本机仓库管理平台预览、导入和导出需求')
    parser.add_argument('--workbench', default='http://127.0.0.1:18843')
    commands = parser.add_subparsers(dest='command', required=True)
    incoming = commands.add_parser('import', help='预览单树 SQL、Markdown 或图谱快照')
    incoming.add_argument('input', type=Path)
    incoming.add_argument('--tree', required=True, help='目标需求树标识')
    incoming.add_argument('--apply', action='store_true')
    outgoing = commands.add_parser('export', help='导出可重新导入的需求 Markdown')
    outgoing.add_argument('output', type=Path)
    outgoing.add_argument('--tree')
    args = parser.parse_args()
    try:
        if args.command == 'import':
            response = transfer(args.workbench, to_bundle(read_tree(args.input), args.tree), apply=args.apply)
            print(json.dumps(response, ensure_ascii=False, indent=2))
            return 2 if response['conflicts'] else 0
        tree = from_bundle(export_bundle(args.workbench, args.tree))
        with args.output.open('xb') as target:
            target.write(export_markdown(tree).encode('utf-8'))
        print(f'{tree.title}：导出 {len(tree.nodes)} 个节点')
    except (OSError, ValueError, TypeError, KeyError) as error:
        parser.exit(1, f'{error}\n')
    return 0


if __name__ == '__main__':
    sys_exit = main()
    raise SystemExit(sys_exit)
