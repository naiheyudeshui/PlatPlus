"""Validate the shipped packages, manifest fixtures, contracts, preset and source locks."""
import hashlib
import json
import sys
from pathlib import Path
from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'platform/backend'))
from build_dev_manual import check_generated
from build_component_catalog import build as build_components
from contracts import SCHEMAS
from validate_repo import check_repository
from validate_requirements import check_snapshot
import manifest_v2
from manuals import manual_catalog
import workbench

SHIPPED = (*workbench.PLUGINS, *workbench.SYSTEM)
# platplus/2 plugins (ADR 0016); their backends may not touch SQLite directly.
PLUGINS_V2 = ('tests/fixtures/v2/cards', 'tests/fixtures/v2/timer', 'tests/fixtures/v2/board', 'tests/fixtures/v2/tree',
              'tests/fixtures/v2/raw', *SHIPPED)


def main():
    repository_plugins = check_repository(ROOT, workbench.PLUGINS)
    requirement_nodes = check_snapshot(ROOT)
    check_generated(ROOT)
    build_components(ROOT, check=True)
    for path in SCHEMAS.glob('*.schema.json'):
        Draft202012Validator.check_schema(json.loads(path.read_text(encoding='utf-8')))
    v2 = [manifest_v2.load_plugin(ROOT / folder) for folder in PLUGINS_V2]
    preset = check_workbench()
    for plugin in v2:
        for path in (plugin.dir / 'backend').glob('*.py'):
            text = path.read_text(encoding='utf-8')
            if 'sqlite3' in text or '.execute(' in text:
                raise AssertionError(f'{path}: platplus/2 插件只经宿主的 Context 读写数据')
    fixtures_v2 = sorted((ROOT / 'tests/fixtures/manifests').glob('*.json'))
    for path in fixtures_v2:
        fixture = json.loads(path.read_text(encoding='utf-8'))
        try:
            manifest_v2.check_manifest(fixture['manifest'])
        except ValueError as error:
            if fixture['error'] not in str(error):
                raise AssertionError(f'{path.name} failed for another reason: {error}') from error
            continue
        raise AssertionError('Invalid platplus/2 manifest accepted: ' + path.name)
    source_lock = json.loads((ROOT / 'third_party/source-lock.json').read_text(encoding='utf-8'))
    for item in source_lock['files']:
        path = ROOT / item['target']
        if content_hash(path) != item['sha256']:
            raise AssertionError('Recorded source changed; document the intentional adaptation: ' + item['target'])
    print(f"OK: {len(list(SCHEMAS.glob('*.schema.json')))} schemas, {len(SHIPPED)} platplus/2 plugins "
          f"({preset} preset interactions), {len(fixtures_v2)} platplus/2 negative fixtures, "
          f"{len(source_lock['files'])} source hashes, {repository_plugins} official plugin directories, "
          f"{requirement_nodes} requirement tree nodes")


def check_workbench():
    """A new workspace installs every official plugin, follows the preset's bind hints and
    confirms each preset interaction under the host's checks; help maps name declared targets."""
    import tempfile
    with tempfile.TemporaryDirectory() as directory:
        bench = workbench.Workbench(ROOT, Path(directory))
        missing = set(bench.host.available) - set(bench.installed_now)
        if missing:
            raise AssertionError(f'official plugins not installed: {sorted(missing)}')
        from contextlib import closing
        with closing(bench.connect()) as con:
            documented = {entry['plugin_id'] for entry in manual_catalog(con, bench.visible_manuals(con))}
            undocumented = set(bench.host.available) - documented
            if undocumented:
                raise AssertionError(f'插件缺少手册首页: {sorted(undocumented)}')
            effective = {spec['id'] for spec in bench.host.interactions(con, effective_only=True)}
        unconfirmed = {spec['id'] for spec in bench.preset['confirm']} - effective
        if unconfirmed:
            raise AssertionError(f'preset interactions not effective: {sorted(unconfirmed)}')
        return len(bench.preset['confirm'])


def content_hash(path):
    """SHA-256 of a recorded file with CRLF read as LF, so the lock holds on any checkout."""
    data = Path(path).read_bytes()
    return hashlib.sha256(data if b'\0' in data else data.replace(b'\r\n', b'\n')).hexdigest()


if __name__ == '__main__':
    main()
