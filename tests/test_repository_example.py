"""REQ-APP-001: build, relocate, launch and read the seeded repository example."""

import hashlib
import importlib.util
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from urllib.request import Request
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / 'examples/repo-workbench'


class RepositoryExampleTests(unittest.TestCase):
    def test_custom_plugin_configuration_in_both_apps(self):
        sys.path.insert(0, str(ROOT / "examples"))
        try:
            from workbench_app import configure
        finally:
            sys.path.remove(str(ROOT / "examples"))
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            def copy(path):
                target = root / path.relative_to(ROOT)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(path.read_bytes())
            copy(ROOT / "apps/workbench/interactions-v2.json")
            for path in (ROOT / "plugins/official").glob("*/plugin.json"):
                copy(path)
                copy(path.parent / "web/main.mjs")
                if (path.parent / "backend").is_dir():
                    (root / path.parent.relative_to(ROOT) / "backend").mkdir()
            custom = root / "plugins/demo-project"
            (custom / "web").mkdir(parents=True)
            (custom / "web/main.mjs").touch()
            manifest = {"id": "demo.project", "format": "platplus/2", "version": "1.0.0",
                        "views": [{"name": "default"}]}
            for name in ("repo-workbench", "learning-workbench"):
                app = ROOT / "examples" / name
                copy(app / "page-template.json")
                config = json.loads((app / "app.json").read_bytes())
                target = root / "examples" / name / "app.json"
                def configure_with(extras):
                    target.write_bytes(json.dumps({**config, "extraPlugins": extras}).encode())
                    return configure(name, root)[2]["plugins"]
                plugin = custom / "plugin.json"
                plugin.write_bytes(json.dumps(manifest).encode())
                self.assertEqual(configure_with(["demo-project"]), (*configure_with([]), "plugins/demo-project"))
                for invalid in ("demo-project", ["official"], ["../test"], ["demo-project"] * 2, [None]):
                    with self.assertRaisesRegex(ValueError, "extraPlugins"):
                        configure_with(invalid)
                for reserved in ("study.mindmap", "official.sqlite-triggers", "system.help"):
                    plugin.write_bytes(json.dumps({**manifest, "id": reserved}).encode())
                    with self.assertRaisesRegex(ValueError, "各不相同|编号前缀"):
                        configure_with(["demo-project"])

    def test_release_relocates_and_uses_only_the_public_seed(self):
        sys.path.insert(0, str(EXAMPLE))
        try:
            from run import load_example
            spec = importlib.util.spec_from_file_location('repository_example_package', EXAMPLE / 'package.py')
            packager = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(packager)
        finally:
            sys.path.remove(str(EXAMPLE))
        with tempfile.TemporaryDirectory() as directory:
            temp = Path(directory)
            archive = packager.build_package(temp / 'example.zip')
            with ZipFile(archive) as release:
                prefix = 'platplus-repo-workbench/'
                entries = {name.removeprefix(prefix) for name in release.namelist()}
                self.assertNotIn('requirements/snapshot.json', entries)
                self.assertFalse(any(name.startswith('requirements/drafts/') for name in entries))
                self.assertFalse(any(name.endswith('.sqlite') or name.startswith('data/') for name in entries))
                self.assertNotIn('plugins/official/tasks/plugin.json', entries)
                self.assertIn('examples/repo-workbench/start.cmd', entries)
                manifest = json.loads(release.read(f'{prefix}BUILD-INFO.json'))
                for name, checksum in manifest['sha256'].items():
                    self.assertEqual(hashlib.sha256(release.read(prefix + name)).hexdigest(), checksum)
                release.extractall(temp)
            root = temp / 'platplus-repo-workbench'
            with subprocess.Popen([sys.executable, '-X', 'utf8', str(root / 'examples/repo-workbench/run.py'), '--port', '0'],
                                  cwd=temp, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, encoding='utf-8') as service:
                try:
                    address = service.stdout.readline().strip().partition('http://')[2]
                    self.assertTrue(address.startswith('127.0.0.1:'), service.poll())
                    with urlopen(f'http://{address}api/health', timeout=5) as response:
                        profile = json.load(response)['profile']
                    self.assertEqual(profile['id'], 'repo-workbench-demo')
                    with urlopen(f'http://{address}api/repository-bundles/export', timeout=5) as response:
                        bundle = json.load(response)
                    seed = load_example('seed.json')
                    seed['plugins']['study.requirements']['nodes'].sort(key=lambda row: row['req_id'])
                    self.assertEqual({key: bundle[key] for key in ('schema', 'plugins', 'references')},
                                     {key: seed[key] for key in ('schema', 'plugins', 'references')})
                    # Connection definitions come from the host preset, while the seed contains the example data.
                    self.assertEqual(bundle['configuration']['interaction'], seed['configuration']['interaction'])
                    connections = {rule['id']: rule for rule in bundle['configuration']['interactions']}
                    self.assertTrue(connections['mindmap>requirements']['enabled'])
                    with urlopen(f'http://{address}plugins/study.repository-bundles/web/main.mjs', timeout=5) as response:
                        self.assertIn(b'repositoryBundlePanel.mjs', response.read())
                    with urlopen(f'http://{address}platform/web/components/repositoryBundlePanel.mjs', timeout=5) as response:
                        self.assertIn(b'/api/repository-bundles', response.read())
                    with urlopen(f'http://{address}api/manuals/page?document=product:repo-workbench', timeout=5) as response:
                        pages = {page['id'] for page in json.load(response)['chapters']}
                    self.assertEqual(pages, {'repository', 'plugin-development', 'requirements', 'repository-layout', 'application'})
                finally:
                    service.terminate()
                    service.wait(timeout=10)

    def test_learning_release_installs_the_official_plugins_in_its_own_database(self):
        with tempfile.TemporaryDirectory() as directory:
            temp = Path(directory)
            archive = temp / 'learning.zip'
            subprocess.run([sys.executable, str(ROOT / 'examples/learning-workbench/package.py'), '--output', str(archive)],
                           check=True, capture_output=True, timeout=30)
            with ZipFile(archive) as release:
                names = release.namelist()
                prefix = 'platplus-learning-workbench/'
                official = sorted((ROOT / 'plugins/official').glob('*/plugin.json'))
                self.assertTrue(all(prefix + path.relative_to(ROOT).as_posix() in names for path in official))
                self.assertIn(prefix + 'plugins/official/review/assets/icon.svg', names)
                self.assertFalse(any(name.endswith('.sqlite') for name in names))
                release.extractall(temp)
            root = temp / 'platplus-learning-workbench'
            args = [sys.executable, '-X', 'utf8', str(root / 'examples/learning-workbench/run.py'), '--port', '0']
            with subprocess.Popen(args, cwd=temp, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  encoding='utf-8') as service:
                try:
                    address = service.stdout.readline().strip().partition('http://')[2]
                    self.assertTrue(address.startswith('127.0.0.1:'), service.poll())
                    with urlopen(f'http://{address}api/v2/plugins', timeout=5) as response:
                        installed = {item['id'] for item in json.load(response)['plugins'] if item['state'] == 'installed'}
                    self.assertEqual(installed, {json.loads(path.read_bytes())['id'] for path in official} | {'system.help'})
                    due = Request(f'http://{address}api/v2/call', headers={'Content-Type': 'application/json'},
                                  data=b'{"plugin":"study.review","function":"review.due"}')
                    with urlopen(due, timeout=5) as response:
                        self.assertIn('主动回忆是什么意思？', response.read().decode('utf-8'))
                finally:
                    service.terminate()
                    service.wait(timeout=10)
            self.assertTrue((root / 'data/learning-workbench/platplus-workbench.sqlite').is_file())

    def test_existing_empty_repository_is_preserved_on_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory)
            args = [sys.executable, '-X', 'utf8', str(EXAMPLE / 'run.py'), '--port', '0', '--data-dir', str(data)]
            for extra in (['--empty'], []):
                with subprocess.Popen(args + extra, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      encoding='utf-8') as service:
                    try:
                        self.assertIn('http://127.0.0.1:', service.stdout.readline())
                    finally:
                        service.terminate()
                        service.wait(timeout=10)
            with closing(sqlite3.connect(data / 'platplus-workbench.sqlite')) as con:
                self.assertIsNone(con.execute("SELECT request_id FROM platplus_operation_log WHERE request_id=?",
                                              ('repo-workbench-example-seed-v1',)).fetchone())
