"""Check the source layout and static Python imports described by REQ-REPO-001."""

import ast
import os
import subprocess
import sys
from pathlib import Path, PurePosixPath


ROOT = Path(__file__).resolve().parents[1]
ENTRY_FILES = ('AGENTS.md', 'README.md', 'REPO_SPEC.md', 'docs/repository-layout.md',
               'platform/schema/README.md', 'apps/workbench/serve.py', 'tooling/validate.py',
               'third_party/source-lock.json', 'plugins/README.md', 'tooling/package_plugins.py')
GENERATED_DIRECTORIES = {'.venv', 'node_modules', '__pycache__', 'build', 'dist'}


def check_tracked_artifacts(root):
    """Check Git's index so local build products can stay in an ordinary checkout."""
    if not (root / '.git').exists():
        return
    files = subprocess.run(['git', '-C', str(root), 'ls-files', '--cached', '-z'],
                           check=True, stdout=subprocess.PIPE).stdout.split(b'\0')
    for entry in files:
        if not entry:
            continue
        path = PurePosixPath(os.fsdecode(entry))
        directories = path.parts[:-1]
        private_requirements = (path.as_posix() in {'requirements/snapshot.json', 'requirements/index.json'}
                                or path.parts[:2] == ('requirements', 'drafts'))
        if (path.parts[0] == 'data' or private_requirements
                or any(part in GENERATED_DIRECTORIES or part.endswith('.files') for part in directories)
                or path.name == '.env' or '.sqlite-' in path.name or path.suffix == '.sqlite'):
            raise ValueError(f'{path}：Git 已跟踪运行数据、本地配置或生成物，请从提交中移除并保留本地副本')


def import_names(statement):
    if isinstance(statement, ast.Import):
        return [alias.name for alias in statement.names]
    if isinstance(statement, ast.ImportFrom) and not statement.level:
        return [statement.module]
    return []


def check_repository(root, configured_plugins):
    """Check source entries, tracked artifacts and static Python imports across owners."""
    for name in ENTRY_FILES:
        if not (root / name).is_file():
            raise ValueError(f'{name}：缺少仓库入口文件，请恢复该文件')
    check_tracked_artifacts(root)

    official = root / 'plugins/official'
    plugins = sorted(path for path in official.iterdir() if path.is_dir() and not path.name.startswith('.'))
    for plugin in plugins:
        if not (plugin / 'plugin.json').is_file():
            raise ValueError(f'{plugin.relative_to(root) / "plugin.json"}：缺少插件清单')
    configured = {root / name for name in configured_plugins}
    for plugin in sorted(configured - set(plugins)):
        raise ValueError(f'{plugin.relative_to(root)}：装配指向不存在的官方插件目录，请核对 PLUGINS')
    for plugin in sorted(set(plugins) - configured):
        raise ValueError(f'{plugin.relative_to(root)}：官方插件未进入工作台装配')

    owners = {}
    for plugin in plugins:
        for module in (plugin / 'backend').rglob('*.py'):
            if module.name != '__init__.py':
                top_level = module.relative_to(plugin / 'backend').parts[0]
                owners.setdefault(Path(top_level).stem, set()).add(plugin.name)
    sources = [(None, root / 'platform/backend')]
    sources += [(plugin.name, plugin / 'backend') for plugin in plugins]
    for owner, directory in sources:
        local_modules = {path.stem for path in directory.iterdir() if path.is_dir() or path.suffix == '.py'} if directory.is_dir() else set()
        for path in sorted(directory.rglob('*.py')):
            relative = path.relative_to(root).as_posix()
            for statement in ast.walk(ast.parse(path.read_text(encoding='utf-8'), filename=relative)):
                for name in import_names(statement):
                    module = name.split('.')[0]
                    targets = owners.get(module, set())
                    if module in local_modules or module in sys.stdlib_module_names or owner in targets:
                        continue
                    for target in sorted(targets):
                        raise ValueError(f'{relative}:{statement.lineno}：直接导入插件 {target} 的 {name}，请改用宿主或插件声明接口')
    return len(plugins)


if __name__ == '__main__':
    sys.path.insert(0, str(ROOT / 'platform/backend'))
    from workbench import PLUGINS

    try:
        count = check_repository(ROOT, PLUGINS)
    except (OSError, SyntaxError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
    print(f'OK: repository layout and imports for {count} official plugins')
