"""Install, launch and package the configured workbench examples."""

import argparse
import hashlib
import json
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import venv
from contextlib import closing
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
APPS = ("repo-workbench", "learning-workbench")


def read_json(path):
    return json.loads(path.read_bytes())


def configure(name, root=ROOT):
    from contracts import validator
    from manifest_v2 import load_plugin

    folder = root / 'examples' / name
    config = read_json(folder / 'app.json')
    page = read_json(folder / 'page-template.json')
    validator('page-template.schema.json').validate(page)
    names = config['plugins']
    if names == 'official':
        from workbench import PLUGINS
        names = [Path(folder).name for folder in PLUGINS]
    if (not isinstance(names, list) or any(not isinstance(item, str) or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', item)
                                          for item in names) or len(names) != len(set(names))):
        raise ValueError('应用配置需要各不相同的官方插件目录名')
    plugins = tuple(f'plugins/official/{item}' for item in names)
    extras = config.get('extraPlugins', [])
    if (not isinstance(extras, list) or any(not isinstance(item, str) or item == 'official'
            or not re.fullmatch(r'[a-z0-9]+(?:[.-][a-z0-9]+)*', item) for item in extras)
            or len(extras) != len(set(extras))):
        raise ValueError('extraPlugins 需要 plugins 下各不相同的自定义插件目录名，例如 demo-project')
    for item in extras:
        path = root / 'plugins' / item
        if path.is_symlink() or path.resolve() != root.resolve() / 'plugins' / item:
            raise ValueError(f'自定义插件目录不能使用链接：{item}')
    plugins += tuple(f'plugins/{item}' for item in extras)
    manifests = [load_plugin(root / folder).manifest for folder in plugins]
    versions = {manifest['id']: manifest['version'] for manifest in manifests}
    if len(versions) != len(plugins):
        raise ValueError('应用需要各不相同的第二版插件')
    for manifest in manifests[len(names):]:
        if manifest['id'].startswith(('official.', 'system.', 'study.')):
            raise ValueError(f"自定义插件请使用自己的编号前缀：{manifest['id']}")
    layout = page['layout']['tree']
    pending = [layout] if layout else []
    while pending:
        node = pending.pop()
        if node['kind'] == 'split':
            pending.extend((node['first'], node['second']))
        elif node['pluginId'] not in page['pluginVersions']:
            raise ValueError(f"布局缺少插件版本登记：{node['pluginId']}")
    for plugin, version in page['pluginVersions'].items():
        if versions.get(plugin) != version:
            raise ValueError(f'布局需要 {plugin} {version}，当前为 {versions.get(plugin, "未安装")}')
    preset = read_json(root / 'apps/workbench/interactions-v2.json')
    by_id = {rule['id']: rule for rule in preset['confirm']}
    rules = []
    for rule_id in config['connections']:
        rule = by_id.get(rule_id)
        if not rule:
            raise ValueError(f'找不到默认连接：{rule_id}')
        required = {rule['source']['plugin'], rule['target']['plugin']}
        required.update(call['function'].split(':', 1)[0] for call in rule.get('calls', []))
        if required - versions.keys():
            raise ValueError(f"连接 {rule_id} 缺少插件：{', '.join(sorted(required - versions.keys()))}")
        rules.append(rule)
    bindings = []
    for hint in preset['bind']:
        if hint['plugin'] in versions:
            target = hint['to']['plugin']
            if target not in versions:
                raise ValueError(f"{hint['plugin']} 的默认表绑定需要 {target}")
            if list(versions).index(target) >= list(versions).index(hint['plugin']):
                raise ValueError(f'请先安装表的来源插件 {target}')
            bindings.append(hint)
    profile = {key: page[key] for key in ('id', 'title', 'layout')}
    manuals = {f'product:{name}': folder} if (folder / 'docs/manual.json').is_file() else {}
    return config, profile, {'plugins': plugins, 'preset': {**preset, 'bind': bindings, 'confirm': rules},
                             'app_manuals': manuals}


def data_directory(name, explicit=None):
    from workbench import DATABASE, LEGACY_DATABASE

    if explicit is not None:
        return explicit.resolve()
    preferred = ROOT / 'data' / name
    legacy = ROOT / 'build/repo-workbench-data'
    if name == 'repo-workbench' and not preferred.exists() and any(
            (legacy / filename).is_file() for filename in (DATABASE, LEGACY_DATABASE)):
        return legacy
    return preferred


def existing_workspace(directory, name):
    from workbench import DATABASE, LEGACY_DATABASE, MARKERS

    db = next((directory / f for f in (DATABASE, LEGACY_DATABASE) if (directory / f).exists()), None)
    if db is None:
        if directory.exists() and (not directory.is_dir() or any(directory.iterdir())):
            raise ValueError(f'数据目录已有内容，找不到工作台数据库：{directory}')
        return False
    try:
        with closing(sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)) as con:
            tables = {row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not tables.intersection(MARKERS):
                raise ValueError(f'请选择 PlatPlus 工作台数据库：{db}')
            if 'platplus_example_app' in tables:
                app = con.execute('SELECT app FROM platplus_example_app').fetchone()
                if app is None or app[0] != name:
                    raise ValueError(f'数据目录属于其他应用：{db}')
    except sqlite3.Error as error:
        raise ValueError(f'无法打开工作台数据库 {db}：{error}') from error
    return True


def start_server(name, port, data_dir=None, *, empty=False, load_demo=None):
    from server import create_server

    config, profile, assembly = configure(name)
    directory = data_directory(name, data_dir)
    existing = existing_workspace(directory, name)

    def initialize(workbench):
        with closing(workbench.connect()) as con, con:
            con.execute('CREATE TABLE IF NOT EXISTS platplus_example_app (app TEXT PRIMARY KEY)')
            con.execute('INSERT OR IGNORE INTO platplus_example_app VALUES (?)', (name,))
        if not existing and not empty:
            load_demo(workbench)

    return create_server(config['port'] if port is None else port, root=ROOT, data_dir=directory,
                         profile=profile, assembly=assembly, initialize=initialize)


def package(name, output):
    _, _, assembly = configure(name)
    output = output.resolve()
    if output.exists():
        raise FileExistsError(f'ZIP 已存在，请指定新文件：{output}')
    output.parent.mkdir(parents=True, exist_ok=True)
    from release_files import check_path, source_files

    included = [ROOT / 'requirements-lock.txt', ROOT / 'examples/workbench_app.py',
                ROOT / 'tooling/release_files.py']
    for folder in ('apps/workbench', 'platform', 'spec/contracts', 'third_party', *assembly['plugins']):
        base = ROOT / folder
        check_path(base, ROOT)
        included.extend(base / path for path in source_files(base, base))
    example = ROOT / 'examples' / name
    included.extend(example / file for file in ('README.md', 'app.json', 'page-template.json', 'seed.json',
                                                'run.py', 'package.py', 'start.sh', 'start.cmd'))
    manual = example / 'docs'
    if manual.is_dir():
        check_path(manual, ROOT)
        included.extend(manual / path for path in source_files(manual, manual))
    if name == 'repo-workbench':
        included.append(ROOT / 'docs/requirements-migration.md')
        included.extend(ROOT / 'tooling' / file for file in ('requirements_cli.py', 'requirements_snapshot.py',
                        'requirements_sql.py', 'requirements_sync.py', 'requirements_workspace.py', 'validate_requirements.py'))
    if (example / 'start.ps1').is_file():
        included.append(example / 'start.ps1')
    prefix = f'platplus-{name}/'
    hashes = {}
    with tempfile.TemporaryDirectory() as staging:
        archive = Path(staging) / 'example.zip'
        with ZipFile(archive, 'w', compression=ZIP_DEFLATED, compresslevel=6) as bundle:
            for path in sorted(set(included)):
                relative = path.relative_to(ROOT)
                if any(part.startswith('.') or part in {'data', 'build', 'dist', '__pycache__', 'node_modules'}
                       for part in relative.parts):
                    continue
                if not path.is_file():
                    raise ValueError(f'打包资源不可用：{relative}')
                check_path(path, ROOT)
                key = relative.as_posix()
                data = path.read_bytes()
                hashes[key] = hashlib.sha256(data).hexdigest()
                bundle.writestr(prefix + key, data)
            bundle.writestr(prefix + 'BUILD-INFO.json', json.dumps(
                {'app': name, 'sha256': hashes}, ensure_ascii=False, indent=2) + '\n')
        target = output.open('xb')
        try:
            with target, archive.open('rb') as source:
                shutil.copyfileobj(source, target)
        except BaseException:
            output.unlink(missing_ok=True)
            raise
    return output


def bootstrap(name, arguments):
    if sys.version_info < (3, 10):
        raise ValueError('需要 Python 3.10 或更新版本')
    if sys.prefix != sys.base_prefix:
        environment = Path(sys.prefix)
        python = Path(sys.executable)
    else:
        environment = ROOT / '.venv'
        python = environment / ('Scripts/python.exe' if sys.platform == 'win32' else 'bin/python')
        if not python.is_file():
            venv.EnvBuilder(with_pip=True).create(environment)
    lock = ROOT / 'requirements-lock.txt'
    revision = hashlib.sha256(lock.read_bytes()).hexdigest()
    recorded = environment / 'platplus-workbench-lock.txt'
    if not recorded.is_file() or recorded.read_text(encoding='ascii') != revision:
        subprocess.run([str(python), '-m', 'pip', 'install', '-r', str(lock)], check=True)
        recorded.write_text(revision, encoding='ascii')
    script = 'package.py' if arguments[:1] == ['--package'] else 'run.py'
    forwarded = arguments[1:] if script == 'package.py' else arguments
    try:
        return subprocess.call([str(python), '-X', 'utf8', str(ROOT / 'examples' / name / script), *forwarded])
    except KeyboardInterrupt:
        return 0


def serve(name, load_demo):
    parser = argparse.ArgumentParser(description=f'启动 {name}')
    parser.add_argument('--port', type=int)
    parser.add_argument('--data-dir', type=Path)
    parser.add_argument('--empty', action='store_true', help='新建空工作区')
    args = parser.parse_args()
    try:
        server = start_server(name, args.port, args.data_dir, empty=args.empty, load_demo=load_demo)
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f'{error}\n')
    print(f'PlatPlus {name}: http://127.0.0.1:{server.server_port}/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


def package_cli(name):
    parser = argparse.ArgumentParser(description=f'打包 {name}')
    parser.add_argument('--output', type=Path, default=ROOT / 'build' / f'platplus-{name}.zip')
    args = parser.parse_args()
    try:
        print(package(name, args.output))
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    if len(sys.argv) < 2 or sys.argv[1] not in APPS:
        sys.exit('请选择 repo-workbench 或 learning-workbench')
    try:
        sys.exit(bootstrap(sys.argv[1], sys.argv[2:]))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
else:
    sys.path[:0] = [str(ROOT / 'platform/backend'), str(ROOT / 'tooling')]
