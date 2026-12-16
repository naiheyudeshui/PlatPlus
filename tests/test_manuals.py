import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'platform/backend'))
from manuals import context_help, install_manuals, manual_catalog, manual_help
from workbench import Workbench


class ManualsTest(unittest.TestCase):
    def test_convention_explicit_mapping_and_context_fallback(self):
        with tempfile.TemporaryDirectory() as directory, closing(sqlite3.connect(':memory:')) as con:
            plugin = Path(directory)
            (plugin / 'plugin.json').write_text(json.dumps({'version': '1.0.0'}), encoding='utf-8')
            (plugin / 'docs').mkdir()
            (plugin / 'docs/help.md').write_text(
                '# Example\n\n## Module {#taskCard}\n\n## Create {#task-create}\n\n'
                '```md\n## Example anchor {#task-create}\n[example only](#missing)\n```\n', encoding='utf-8')
            con.row_factory = sqlite3.Row
            install_manuals(con, {'example.help': plugin, 'study.tasks': ROOT / 'plugins/official/tasks'},
                            lambda _: {'taskCard', 'task.create', 'task.save'})
            self.assertEqual(manual_help(con, 'example.help', 'task.create', None)['anchor'], 'task-create')
            explicit = manual_help(con, 'study.tasks', 'task.create', None)
            self.assertEqual((explicit['pageId'], explicit['anchor']), ('add', 'task-title'))
            self.assertIsNone(manual_help(con, 'example.help', 'task.save', None))
            module = context_help(con, 'example.help', 'task.save', 'taskCard', 'zh-CN')
            self.assertEqual((module['documentId'], module['pageId'], module['anchor'], module['fallback']),
                             ('plugin:example.help', 'home', 'taskCard', True))
            home = context_help(con, 'example.help', 'task.save', None, 'zh-CN')
            self.assertEqual((home['pageId'], home['anchor'], home['fallback']), ('home', None, True))
            self.assertEqual([entry['id'] for entry in manual_catalog(con, {'example.help'})], ['plugin:example.help'])

    def test_invalid_markdown_anchors_and_links(self):
        with tempfile.TemporaryDirectory() as directory:
            plugin = Path(directory)
            (plugin / 'plugin.json').write_text(json.dumps({'version': '1.0.0'}), encoding='utf-8')
            (plugin / 'docs').mkdir()
            for body, reason in [
                ('## A {#anchor}\n## B {#anchor}', '重复锚点'),
                ('[Local](#missing)', '找不到锚点'),
                ('[Markdown](missing.md)', '找不到已登记的页面'),
                ('[Markdown](help.md#missing)', '找不到文档、页面或锚点'),
                ('[Chapter](/help?document=plugin:example.help&page=missing)', '找不到文档、页面或锚点'),
            ]:
                with self.subTest(body=body), closing(sqlite3.connect(':memory:')) as con:
                    (plugin / 'docs/help.md').write_text('# Example\n\n' + body, encoding='utf-8')
                    with self.assertRaisesRegex(ValueError, reason):
                        install_manuals(con, {'example.help': plugin}, lambda _: set())

    def test_relative_manual_links_open_inside_the_reader(self):
        with tempfile.TemporaryDirectory() as directory, closing(sqlite3.connect(':memory:')) as con:
            plugin = Path(directory)
            (plugin / 'plugin.json').write_text(json.dumps({'version': '1.0.0'}), encoding='utf-8')
            (plugin / 'docs').mkdir()
            (plugin / 'docs/help.md').write_text('# Example\n\n[Details](help.md#details)\n\n## Details {#details}\n',
                                                encoding='utf-8')
            con.row_factory = sqlite3.Row
            install_manuals(con, {'example.help': plugin}, lambda _: set())
            chapter = context_help(con, 'example.help', None, None, 'zh-CN')['chapters'][0]
            self.assertIn('[Details](/help?document=plugin%3Aexample.help&page=home&anchor=details)', chapter['body_md'])

    def test_catalog_and_context_follow_workspace_installation(self):
        with tempfile.TemporaryDirectory() as directory:
            bench = Workbench(ROOT, Path(directory))
            document = 'plugin:study.tasks'
            context = {'plugin': 'study.tasks', 'target': 'task.create', 'module': 'taskCard'}
            self.assertIn(document, {item['id'] for item in bench.read('/api/manuals/catalog', {})['documents']})
            self.assertEqual(bench.read('/api/manuals/context', context)['anchor'], 'task-title')
            bench.host.uninstall('study.tasks')
            self.assertNotIn(document, {item['id'] for item in bench.read('/api/manuals/catalog', {})['documents']})
            self.assertIsNone(bench.read('/api/manuals/context', context))
