"""List, package and copy selected PlatPlus plugin sources (REQ-REPO-002)."""

import argparse
import json
import shutil
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'platform/backend'))
from release_files import source_files, check_path, OMIT_DIRS
from manuals import validate_plugin_manual
from jsonschema import ValidationError
from manifest_v2 import load_plugin


@dataclass
class Entry:
    directory: Path
    plugin_id: str = ''
    format: str = ''
    files: tuple = ()
    error: str = ''


def inspect_plugins(root):
    """Use the host's validation of an individual plugin directory, without loading its code."""
    root = root.resolve()
    folders = [root]
    official = root / 'official'
    if official.is_dir():
        check_path(official, root)
        folders.append(official)
    entries = []
    for folder in folders:
        for directory in sorted(folder.iterdir()):
            if directory == official or directory.name.startswith('.') or directory.name in OMIT_DIRS:
                continue
            if not (directory.is_dir() or directory.is_symlink()):
                continue
            entry = Entry(directory)
            entries.append(entry)
            try:
                check_path(directory, root)
                entry.files = tuple(source_files(directory, directory))
                manifest = json.loads((directory / 'plugin.json').read_text(encoding='utf-8'))
                if not isinstance(manifest, dict):
                    raise ValueError('plugin.json：清单必须是 JSON 对象')
                entry.format = manifest.get('format', '')
                plugin_id = manifest.get('id')
                if isinstance(plugin_id, str):
                    entry.plugin_id = plugin_id
                plugin = load_plugin(directory)
                entry.plugin_id = plugin.id
                validate_plugin_manual(plugin)
            except (OSError, ValueError, ValidationError) as error:
                entry.error = f'{error.json_path}：{error.message}' if isinstance(error, ValidationError) else str(error)
    counts = Counter(entry.plugin_id for entry in entries if entry.plugin_id)
    for entry in entries:
        if counts[entry.plugin_id] > 1:
            entry.error = f'plugin.json：插件 ID {entry.plugin_id} 重复'
    return entries


def select(entries, ids, all_plugins):
    if all_plugins == bool(ids):
        raise ValueError('请选择一个或多个插件 ID，或使用 --all')
    if all_plugins:
        return [entry for entry in entries if not entry.error]
    by_id = {entry.plugin_id: entry for entry in entries if entry.plugin_id}
    selected = []
    for plugin_id in dict.fromkeys(ids):
        entry = by_id.get(plugin_id)
        if entry is None:
            raise ValueError(f'找不到可识别的插件 {plugin_id}，请用 list 查看目录及检查结果')
        if entry.error:
            raise ValueError(f'{plugin_id}：{entry.error}')
        selected.append(entry)
    return selected


def write_zip(entry, target):
    with target.open('xb') as output:
        try:
            with ZipFile(output, 'w', compression=ZIP_DEFLATED) as archive:
                for relative in entry.files:
                    archive.write(entry.directory / relative, (Path(entry.directory.name) / relative).as_posix())
        except BaseException:
            output.close()
            target.unlink()
            raise


def install_files(entry, target):
    target.mkdir()
    try:
        for relative in entry.files:
            destination = target / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(entry.directory / relative, destination)
    except BaseException:
        shutil.rmtree(target)
        raise


def publish(entries, destination, command):
    if not entries:
        raise ValueError('没有合规插件可处理')
    destination = destination.resolve()
    targets = []
    names = set()
    for entry in entries:
        if destination.is_relative_to(entry.directory):
            raise ValueError(f'输出目录不能位于选中的插件内：{destination}')
        name = f'{entry.plugin_id}.zip' if command == 'package' else entry.directory.name
        target = destination / name
        if name.casefold() in names or target.exists() or target.is_symlink():
            raise ValueError(f'{target}：目标名称冲突，请选择其他目录或插件')
        names.add(name.casefold())
        targets.append(target)
    destination.mkdir(parents=True, exist_ok=True)
    writer = write_zip if command == 'package' else install_files
    for entry, target in zip(entries, targets):
        writer(entry, target)
        print(f'{entry.plugin_id}  {target}')


def main():
    parser = argparse.ArgumentParser(description='检查、批量打包或安装 PlatPlus 插件文件')
    parser.add_argument('--source', type=Path, default=ROOT / 'plugins', help='插件源目录，默认仓库的 plugins/')
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('list', help='列出合规插件和不合规目录，显示原因')
    for command, description in (
        ('package', '将选中的插件分别打成 ZIP'),
        ('install', '将选中的插件文件放入指定目录'),
    ):
        action = sub.add_parser(command, help=description, description=description)
        action.add_argument('ids', nargs='*', metavar='PLUGIN_ID', help='插件清单的 ID，可填写多个')
        action.add_argument('--all', action='store_true', help='选择全部合规插件')
        action.add_argument('--output', type=Path, required=True, help='目标目录')
    args = parser.parse_args()
    try:
        entries = inspect_plugins(args.source)
        if args.command == 'list':
            for entry in entries:
                label = entry.directory.relative_to(args.source.resolve())
                if entry.error:
                    print(f'不合规  {label}  {entry.error}')
                else:
                    print(f'合规    {label}  {entry.plugin_id}  {entry.format}')
        else:
            publish(select(entries, args.ids, args.all), args.output, args.command)
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
