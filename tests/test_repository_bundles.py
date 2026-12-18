"""Exercise the repository exchange through the public workbench routes (REQ-SPEC-007/008)."""

from contextlib import closing
from copy import deepcopy
from pathlib import Path
import sys
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from jsonschema import ValidationError


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'platform/backend'))
from repository_bundles import CONNECTION, IMPORT, MINDMAP, REQUIREMENTS, SCHEMA
from requirements_core import append_discussion, new_question
from workbench import Workbench
from workbench_plugins import ConflictError


API = '/api/repository-bundles/'


def sample_bundle():
    def node(key, parent=None):
        return dict(id=key, parent_id=parent, title=key, content_md='参考正文', sort_order=1,
                    item_type='topic', status='active', source_ref='', created_at='2026-12-15 10:30:00',
                    updated_at='2026-12-15T10:30:00.000')

    return {
        'schema': SCHEMA,
        'plugins': {
            MINDMAP: {'nodes': [node('child', 'root'), node('root')]},
            REQUIREMENTS: {'trees': [{'id': 'tree', 'title': '仓库规范'}], 'nodes': [
                dict(req_id='REQ-APP-001', tree_id='tree', parent_id=None, revision=3,
                     title='仓库管理示例', content_md='按文档重建'),
            ]},
        },
        'configuration': {'interaction': {'enabled': False}},
        'references': [
            {'requirementId': 'REQ-APP-001', 'nodeId': 'child', 'state': 'ok'},
            {'requirementId': 'REQ-APP-001', 'nodeId': 'gone', 'state': 'deleted',
             'createdAt': '2026-12-15T10:30:00.000Z', 'orphanedAt': '2026-12-15T12:30:00.000Z'},
        ],
    }


class RepositoryBundleTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.bench = Workbench(ROOT, Path(temporary.name))

    def preview(self, bundle, **options):
        return self.bench.write(API + 'preview', {'bundle': bundle, **options})

    def apply(self, bundle, preview, request_id='bundle-test', **options):
        return self.bench.write(API + 'import', {'bundle': bundle, 'previewToken': preview['previewToken'],
                                                'requestId': request_id, **options})

    def sql(self, statement, *args):
        with closing(self.bench.connect()) as con:
            return [tuple(row) for row in con.execute(statement, args)]

    def test_bundle_roundtrip_keeps_hierarchy_links_provenance_and_local_configuration(self):
        bundle = sample_bundle()
        preview = self.preview(bundle)
        self.assertEqual(preview['conflicts'], [])
        self.assertEqual(preview['counts'], {'insert': 4, 'unchanged': 0, 'references': 2})
        self.assertEqual(self.sql('SELECT count(*) FROM pp_study_requirements__nodes'), [(0,)])
        result = self.apply(bundle, preview)
        self.assertEqual(self.apply(bundle, preview), result, 'same request replays the original receipt')
        self.assertEqual(self.sql('SELECT operation,entry FROM platplus_operation_log WHERE request_id=?', 'bundle-test'),
                         [(IMPORT, 'bundle')])
        self.assertEqual(self.sql("""SELECT count(*) FROM platplus_cell_change
            WHERE request_id=? AND table_name NOT GLOB 'ppr_*'""", 'bundle-test'), [(4,)])
        self.assertEqual(self.sql("""SELECT count(*) FROM platplus_cell_change
            WHERE request_id=? AND table_name GLOB 'ppr_*' AND change='insert'""", 'bundle-test'), [(2,)])
        exported = self.bench.read(API + 'export', {})
        self.assertEqual(exported['plugins'][MINDMAP]['nodes'][0]['parent_id'], 'root')
        self.assertTrue(exported['configuration']['interaction']['enabled'])
        self.assertEqual([ref['state'] for ref in exported['references']], ['ok', 'deleted'])
        self.assertEqual(exported['references'][1]['orphanedAt'], '2026-12-15T12:30:00.000Z')
        live = self.bench.host.referenced_by(MINDMAP, 'nodes', 'child')
        self.assertEqual([(ref['plugin'], ref['key']) for ref in live], [(REQUIREMENTS, 'REQ-APP-001')])
        self.assertEqual(self.preview(exported)['counts'], {'insert': 0, 'unchanged': 4, 'references': 0})

    def test_configuration_is_applied_only_when_requested(self):
        bundle = sample_bundle()
        preview = self.preview(bundle, applyConfiguration=True)
        self.assertTrue(preview['configuration']['currentEnabled'])
        self.assertFalse(preview['configuration']['incomingEnabled'])
        self.assertEqual(preview['conflicts'], [])
        self.assertEqual(self.bench.host.interaction(CONNECTION)['state'], 'confirmed')
        self.apply(bundle, preview, applyConfiguration=True)
        self.assertEqual(self.bench.host.interaction(CONNECTION)['state'], 'disabled')
        self.assertEqual(len(self.bench.read(API + 'export', {})['references']), 2)

    def test_selected_tree_exports_only_its_nodes_and_evidence_ancestry(self):
        bundle = sample_bundle()
        plugins = bundle['plugins']
        plugins[REQUIREMENTS]['trees'].append({'id': 'other-tree', 'title': '另一棵树'})
        plugins[REQUIREMENTS]['nodes'].append({**plugins[REQUIREMENTS]['nodes'][0], 'req_id': 'REQ-APP-002',
                                                'tree_id': 'other-tree'})
        plugins[MINDMAP]['nodes'].append({**plugins[MINDMAP]['nodes'][0], 'id': 'other-source'})
        bundle['references'].append({'requirementId': 'REQ-APP-002', 'nodeId': 'other-source', 'state': 'ok'})
        self.apply(bundle, self.preview(bundle))
        self.assertEqual({row['id'] for row in self.bench.read(API + 'export-options', {})['trees']},
                         {'tree', 'other-tree'})
        selected = self.bench.read(API + 'export', {'tree': 'tree'})
        self.assertEqual([row['id'] for row in selected['plugins'][REQUIREMENTS]['trees']], ['tree'])
        self.assertEqual([row['req_id'] for row in selected['plugins'][REQUIREMENTS]['nodes']], ['REQ-APP-001'])
        self.assertEqual([row['id'] for row in selected['plugins'][MINDMAP]['nodes']], ['child', 'root'])
        self.assertEqual({row['requirementId'] for row in selected['references']}, {'REQ-APP-001'})
        self.assertTrue(all(rule['id'] == CONNECTION for rule in selected['configuration']['interactions']))
        with self.assertRaisesRegex(ValueError, '找不到所选需求树'):
            self.bench.read(API + 'export', {'tree': 'unknown-tree'})

        with TemporaryDirectory() as target:
            restored = Workbench(ROOT, Path(target))
            preview = restored.write(API + 'preview', {'bundle': selected})
            self.assertEqual(preview['conflicts'], [])
            restored.write(API + 'import', {'bundle': selected, 'previewToken': preview['previewToken'],
                                            'requestId': 'restore-selected'})
            reread = restored.read(API + 'export', {})
            self.assertEqual(reread['plugins'], selected['plugins'])
            self.assertEqual(reread['references'], selected['references'])

    def test_bundle_roundtrip_keeps_question_discussion(self):
        bundle = sample_bundle()
        ident = 'Q-APP-021'
        parent = 'REQ-APP-001'
        content = new_question(ident, parent, '是否保留目标配置？')
        content = append_discussion(content, 'reply', '导入时能预览吗？', 1)
        content = append_discussion(content, 'response', '预览会列出两边的配置。', 1)
        content = append_discussion(content, 'next', '是否默认保留目标工作区的连接？', 1)
        question = dict(req_id=ident, tree_id='tree', parent_id=parent, revision=4,
                        title='[待定] 目标配置', content_md=content)
        bundle['plugins'][REQUIREMENTS]['nodes'].append(question)
        self.apply(bundle, self.preview(bundle))
        exported = self.bench.read(API + 'export', {})['plugins'][REQUIREMENTS]['nodes']
        self.assertIn(question, exported)
        nodes = self.bench.host.call(REQUIREMENTS, 'requirement.list', args={'tree_id': 'tree'})['value']['nodes']
        saved = next(node for node in nodes if node['req_id'] == ident)
        self.assertEqual(saved['discussion'][0]['reply'], '导入时能预览吗？')
        self.assertEqual(saved['discussion'][1]['question'], '是否默认保留目标工作区的连接？')
        self.assertEqual(saved['status'], 'OPEN')

    def test_plugin_exports_limit_the_scope_and_keep_the_selected_branch_importable(self):
        bundle = sample_bundle()
        records = bundle['plugins'][REQUIREMENTS]['nodes']
        root = records[0]
        child, question, sibling = 'REQ-APP-002', 'Q-APP-002', 'REQ-APP-003'
        records.extend([
            {**root, 'req_id': child, 'parent_id': root['req_id']},
            {**root, 'req_id': question, 'parent_id': child, 'content_md': new_question(question, child, '如何验证？')},
            {**root, 'req_id': sibling, 'parent_id': root['req_id']},
        ])
        self.apply(bundle, self.preview(bundle))
        branch = self.bench.read(API + 'export', {'scope': REQUIREMENTS, 'tree': 'tree', 'node': child})
        self.assertEqual({row['req_id'] for row in branch['plugins'][REQUIREMENTS]['nodes']},
                         {root['req_id'], child, question})
        self.assertEqual(branch['configuration']['interactions'], [])
        self.assertEqual(len(branch['references']), 2)
        mindmap = self.bench.read(API + 'export', {'scope': MINDMAP})
        self.assertEqual(mindmap['references'], [])
        self.assertEqual(mindmap['plugins'][REQUIREMENTS], {'trees': [], 'nodes': []})
        with self.assertRaisesRegex(ValueError, '含需求的数据包'):
            self.preview(branch, scope=MINDMAP)
        with self.assertRaisesRegex(ValueError, '没有需求树'):
            self.preview(mindmap, scope=REQUIREMENTS)
        with self.assertRaisesRegex(ValueError, '连接设置'):
            self.preview(branch, scope=REQUIREMENTS, applyConfiguration=True)

        with TemporaryDirectory() as target:
            restored = Workbench(ROOT, Path(target))
            for scope, exported in ((MINDMAP, mindmap), (REQUIREMENTS, branch)):
                preview = restored.write(API + 'preview', {'bundle': exported, 'scope': scope})
                self.assertEqual(preview['conflicts'], [])
                restored.write(API + 'import', {'bundle': exported, 'scope': scope,
                                                'previewToken': preview['previewToken'], 'requestId': scope})
            self.assertEqual(restored.read(API + 'export', {'scope': REQUIREMENTS, 'tree': 'tree'}), branch)

    def test_conflicting_requirement_is_selected_as_a_whole_and_revisions_are_local(self):
        bundle = sample_bundle()
        self.apply(bundle, self.preview(bundle))
        row = bundle['plugins'][REQUIREMENTS]['nodes'][0]
        row.update(title='包内标题', content_md='包内整份正文', revision=900)
        preview = self.preview(bundle)
        conflict = preview['nodeConflicts'][0]
        key = row['req_id']
        self.assertEqual((conflict['key'], conflict['local']['title'], conflict['incoming']['title']),
                         (key, '仓库管理示例', '包内标题'))
        local = dict(nodes={key: 'local'})
        self.apply(bundle, self.preview(bundle, choices=local), 'keep-local', choices=local)
        self.assertEqual(self.sql('SELECT title,revision FROM pp_study_requirements__nodes'), [('仓库管理示例', 3)])
        incoming = dict(nodes={key: 'incoming'})
        resolved = self.preview(bundle, choices=incoming)
        self.assertEqual(resolved['conflicts'], [])
        self.assertEqual(resolved['replacementCount'], 1)
        with self.assertRaisesRegex(ConflictError, '重新预览'):
            self.apply(bundle, resolved, 'changed-choice', choices=local)
        self.apply(bundle, resolved, 'replace', choices=incoming)
        self.assertEqual(self.sql('SELECT title,content_md,revision FROM pp_study_requirements__nodes'),
                         [('包内标题', '包内整份正文', 4)])
        self.assertEqual(len(self.bench.host.referenced_by(MINDMAP, 'nodes', 'child')), 1)

    def test_connection_differences_can_be_skipped_while_applying_other_rules(self):
        bundle = sample_bundle()
        rules = self.bench.read(API + 'export', {})['configuration']['interactions']
        selected = next(rule for rule in rules if rule['id'] != CONNECTION)
        selected['enabled'] = False
        mismatched = next(rule for rule in rules if rule['id'] == CONNECTION)
        mismatched['definition']['target']['module'] = 'unavailable'
        bundle['configuration']['interactions'] = [mismatched, selected]
        bad = {'connections': {CONNECTION: 'incoming'}}
        self.assertIn('规则定义不同', self.preview(bundle, choices=bad)['conflicts'][0]['reason'])
        choices = {'connections': {selected['id']: 'incoming'}}
        preview = self.preview(bundle, choices=choices)
        self.assertEqual(preview['conflicts'], [])
        self.assertEqual([rule['choice'] for rule in preview['connections']], ['local', 'incoming'])
        self.apply(bundle, preview, choices=choices)
        self.assertEqual(self.bench.host.interaction(CONNECTION)['state'], 'confirmed')
        self.assertEqual(self.bench.host.interaction(selected['id'])['state'], 'disabled')

    def test_selecting_a_different_connection_definition_uses_the_target_preset(self):
        bundle = sample_bundle()
        key = 'tasks>pomodoro'
        rules = self.bench.read(API + 'export', {})['configuration']['interactions']
        bundle['configuration']['interactions'] = [next(rule for rule in rules if rule['id'] == key)]
        self.bench.host.set_call_state(key, 1, False)
        self.assertTrue(self.bench.host.interaction(key)['calls'][1]['disabled'])
        choices = {'connections': {key: 'incoming'}}
        preview = self.preview(bundle, choices=choices)
        self.assertEqual(preview['conflicts'], [])
        self.assertTrue(preview['connections'][0]['different'])
        self.apply(bundle, preview, choices=choices)
        self.assertNotIn('disabled', self.bench.host.interaction(key)['calls'][1])

    def test_rejects_stale_preview_and_conflicts_without_partial_inserts(self):
        bundle = sample_bundle()
        preview = self.preview(bundle)
        self.bench.host.call(MINDMAP, 'node.create', args={'title': '预览后新增'}, request_id='concurrent-write')
        with self.assertRaisesRegex(ConflictError, '重新预览'):
            self.apply(bundle, preview)
        self.assertEqual(self.sql('SELECT count(*) FROM pp_study_requirements__nodes'), [(0,)])
        self.apply(bundle, self.preview(bundle))
        changed = deepcopy(bundle)
        changed['plugins'][REQUIREMENTS]['trees'][0]['title'] = '不同的同编号树'
        changed['plugins'][MINDMAP]['nodes'].append({**bundle['plugins'][MINDMAP]['nodes'][0], 'id': 'pending'})
        conflict = self.preview(changed)
        self.assertEqual(conflict['conflicts'][0]['key'], 'tree')
        with self.assertRaisesRegex(ConflictError, '有冲突'):
            self.apply(changed, conflict, 'bundle-conflict')
        self.assertEqual(self.sql('SELECT count(*) FROM pp_study_mindmap__nodes WHERE id=?', 'pending'), [(0,)])

    def test_rejects_executable_config_and_subtree_with_a_cycle(self):
        bundle = sample_bundle()
        bundle['configuration']['interaction']['sql'] = 'SELECT 1'
        with self.assertRaises(ValidationError):
            self.preview(bundle)
        bundle = sample_bundle()
        bundle['plugins'][MINDMAP]['nodes'][1]['parent_id'] = 'child'
        self.assertIn('父子关系成环', [item['reason'] for item in self.preview(bundle)['conflicts']])

    def test_guard_failure_rolls_back_earlier_tables_in_preview_and_import(self):
        with closing(self.bench.connect()) as con, con:
            con.execute("""CREATE TRIGGER test_reject_requirement BEFORE INSERT ON pp_study_requirements__nodes
                BEGIN SELECT RAISE(ABORT,'需求表拒绝测试行'); END""")
        bundle = sample_bundle()
        preview = self.preview(bundle, applyConfiguration=True)
        self.assertIn('需求表拒绝测试行', preview['conflicts'][0]['reason'])
        with self.assertRaisesRegex(sqlite3.IntegrityError, '需求表拒绝测试行'):
            self.apply(bundle, preview, applyConfiguration=True)
        self.assertEqual(self.sql('SELECT count(*) FROM pp_study_mindmap__nodes'), [(0,)])
        self.assertEqual(self.sql('SELECT count(*) FROM pp_study_requirements__trees'), [(0,)])
        self.assertEqual(self.bench.host.interaction(CONNECTION)['state'], 'confirmed')

    def test_import_uses_destinations_active_binding(self):
        with closing(self.bench.connect()) as con, con:
            con.execute('''CREATE TABLE another_node_store (
                id TEXT PRIMARY KEY, parent_id TEXT REFERENCES another_node_store(id) ON DELETE RESTRICT,
                sort_order INTEGER, title TEXT, content_md TEXT, item_type TEXT, status TEXT,
                source_ref TEXT, created_at TEXT, updated_at TEXT)''')
        self.bench.host.bind(MINDMAP, 'nodes', 'another_node_store')
        bundle = sample_bundle()
        self.apply(bundle, self.preview(bundle))
        self.assertEqual(self.sql('SELECT id,parent_id FROM another_node_store ORDER BY id'),
                         [('child', 'root'), ('root', None)])
        self.assertEqual(self.sql('SELECT count(*) FROM pp_study_mindmap__nodes'), [(0,)])
