"""Exercise the plugin distribution commands as a repository user runs them."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'tooling/package_plugins.py'


class PackagePluginsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.source = self.root / 'plugins'
        for name in ('tasks', 'table-grid', 'metrics'):
            shutil.copytree(ROOT / 'plugins/official' / name, self.source / 'official' / name)
        (self.source / 'broken').mkdir()
        (self.source / 'official/tasks/private').mkdir()
        (self.source / 'official/tasks/private/example.json').write_text('{}', encoding='utf-8')
        (self.source / 'official/tasks/runtime.sqlite').touch()

    def command(self, *args, ok=True, source=None):
        result = subprocess.run(
            [sys.executable, '-X', 'utf8', str(SCRIPT), '--source', str(source or self.source), *map(str, args)],
            capture_output=True, encoding='utf-8', cwd=self.root,
        )
        self.assertEqual(result.returncode, 0 if ok else 1, result.stdout + result.stderr)
        return result.stdout if ok else result.stderr

    def test_list_and_package_all_compliant_plugins(self):
        listed = self.command('list')
        self.assertIn('study.tasks  platplus/2', listed)
        self.assertIn('study.table-grid  platplus/2', listed)
        self.assertIn('study.metrics  platplus/2', listed)
        self.assertRegex(listed, r'不合规.*broken.*plugin\.json')
        self.assertIn('--output', self.command('package', '--help'))
        output = self.root / 'archives'
        self.command('package', '--all', '--output', output)
        self.assertEqual({p.name for p in output.iterdir()}, {'study.tasks.zip', 'study.table-grid.zip', 'study.metrics.zip'})
        with ZipFile(output / 'study.tasks.zip') as archive:
            paths = archive.namelist()
            self.assertIn('tasks/plugin.json', paths)
            self.assertIn('tasks/web/main.mjs', paths)
            self.assertFalse(any('private' in path or path.endswith('.sqlite') for path in paths))
            self.assertIsNone(archive.testzip())
            unpacked = self.root / 'unpacked'
            archive.extractall(unpacked)
        self.assertIn('study.tasks  platplus/2', self.command('list', source=unpacked))
        original = (output / 'study.tasks.zip').read_bytes()
        self.command('package', 'study.tasks', '--output', output, ok=False)
        self.assertEqual((output / 'study.tasks.zip').read_bytes(), original)

    def test_legacy_manifest_cannot_be_packaged_or_installed(self):
        directory = self.source / 'legacy'
        directory.mkdir()
        (directory / 'plugin.json').write_text(json.dumps({
            'format': 'platplus/1', 'id': 'fixture.legacy', 'version': '1.0.0',
        }), encoding='utf-8')
        output = self.root / 'legacy-output'
        for command in ('package', 'install'):
            error = self.command(command, 'fixture.legacy', '--output', output, ok=False)
            self.assertIn('plugin.json', error)
            self.assertIn('platplus/2', error)
            self.assertFalse(output.exists())

    def test_install_selection_and_check_conflicts_before_copying(self):
        output = self.root / 'installed'
        self.command('install', 'study.table-grid', '--output', output)
        self.assertTrue((output / 'table-grid/plugin.json').is_file())
        self.assertFalse((output / 'tasks').exists())
        error = self.command('install', 'study.tasks', 'study.table-grid', '--output', output, ok=False)
        self.assertIn('目标名称冲突', error)
        self.assertFalse((output / 'tasks').exists())
        self.command('install', 'study.tasks', '--output', output)
        self.assertFalse((output / 'tasks/private').exists())
        self.assertNotIn('不合规', self.command('list', source=output))
