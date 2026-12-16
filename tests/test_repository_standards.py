"""Negative cases for the REQ-REPO-001 and REQ-SPEC-001 validation commands."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'tooling'), str(ROOT / 'platform/backend')]
from validate_repo import ENTRY_FILES, check_repository, check_tracked_artifacts
from validate_requirements import check_requirements
from requirements_core import append_discussion, new_question, update_metadata


class RepositoryStandardsTests(unittest.TestCase):
    def test_generated_database_is_allowed_locally_but_refused_in_the_git_index(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            seed = root / 'seed.json'
            seed.write_text('{}', encoding='utf-8')
            database = root / 'build/example.sqlite'
            database.parent.mkdir()
            database.touch()
            subprocess.run(['git', '-C', str(root), 'add', '--', seed.name], check=True)
            check_tracked_artifacts(root)
            subprocess.run(['git', '-C', str(root), 'add', '-f', '--', 'build/example.sqlite'], check=True)
            with self.assertRaisesRegex(ValueError, r'build/example\.sqlite.*已跟踪'):
                check_tracked_artifacts(root)

    def test_static_imports_follow_plugin_ownership(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            configured = ('plugins/official/notes', 'plugins/official/calendar')
            for name in (*ENTRY_FILES, *(f'{plugin}/plugin.json' for plugin in configured)):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
            notes = root / configured[0] / 'backend/notes_data.py'
            calendar = root / configured[1] / 'backend/schedule.py'
            for path in (notes, calendar):
                path.parent.mkdir()
                path.touch()
            notes.write_text('import notes_data\n', encoding='utf-8')
            self.assertEqual(check_repository(root, configured), 2)

            calendar.write_text('def load():\n    from notes_data import records\n', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, r'schedule\.py:2.*插件 notes'):
                check_repository(root, configured)
            (root / configured[0] / 'plugin.json').unlink()
            with self.assertRaisesRegex(ValueError, r'plugin\.json.*缺少插件清单'):
                check_repository(root, configured)

    def test_requirement_dependency_cycle_and_missing_file(self):
        snapshot, index = sample_requirements()
        node = next(row for row in snapshot['nodes'] if row.get('req_id') == 'REQ-SPEC-001')
        original = node['content_md']
        node['content_md'] = original.replace('depends_on: []', 'depends_on: [REQ-REPO-001]')
        with self.assertRaisesRegex(ValueError, '需求依赖成环'):
            check_requirements(ROOT, snapshot, index)
        node['content_md'] = original.replace('test_refs: []', 'test_refs: [tests/missing.py]')
        with self.assertRaisesRegex(ValueError, 'REQ-SPEC-001.*test_refs.*missing.py'):
            check_requirements(ROOT, snapshot, index)
        node['content_md'] = original.replace('test_refs: []', 'test_refs: [tests/test_requirements_exchange.py]')
        self.assertEqual(check_requirements(ROOT, snapshot, index), len(index['nodes']))

    def test_unanswered_related_question_keeps_requirement_open(self):
        snapshot, index = sample_requirements()
        question = {
            'req_id': 'Q-TEST-001', 'node_type': 'QUESTION', 'status': 'OPEN',
            'node_id': 'question', 'title': '[待定] Q-TEST-001',
        }
        content = '```yaml\nreq_id: Q-TEST-001\nnode_type: QUESTION\nstatus: OPEN\nrelated_reqs: [REQ-SPEC-001]\n```'
        snapshot['nodes'].append(dict(question, parent_id='root', content_md=content))
        index['nodes'].append(question)
        with self.assertRaisesRegex(ValueError, 'REQ-SPEC-001.*Q-TEST-001'):
            check_requirements(ROOT, snapshot, index)

    def test_duplicate_recovery_cycle_is_rejected(self):
        snapshot, _ = sample_requirements()
        for req_id, other in [('Q-TEST-001', 'Q-TEST-002'), ('Q-TEST-002', 'Q-TEST-001')]:
            body = new_question(req_id, 'REQ-SPEC-001', f'{req_id} 是否归并？')
            for section, value in [('reply', '同意。'), ('response', '记录。'), ('conclusion', '合并。')]:
                body = append_discussion(body, section, value, 1)
            body = update_metadata(body, status='CLOSED', disposition='duplicate', target_req=other)
            snapshot['nodes'].append(dict(node_id=req_id, parent_id='SPEC',
                                          content_md=body, title=f'[已回收] {req_id}'))
        with self.assertRaisesRegex(ValueError, '重复问题指向成环'):
            check_requirements(ROOT, snapshot)


def sample_requirements():
    fields = {
        'generated_at': '2026-12-15T20:13:08+08:00',
        'source': 'https://example.invalid', 'tree': {'config_id': 'sample', 'name': '样例'},
    }
    root = {'node_id': 'root', 'title': '需求树', 'content_md': ''}
    snapshot = dict(fields, schema='platplus.requirements-snapshot/v1', root_node_id='root', nodes=[root])
    index = dict(fields, schema='platplus.requirements-index/v1', nodes=[])
    for domain in ('SPEC', 'REPO', 'DEV', 'HELP'):
        req_id = f'REQ-{domain}-001'
        row = {'req_id': req_id, 'node_type': 'FEATURE', 'status': 'DRAFT',
               'title': f'[DRAFT] {req_id}', 'node_id': domain}
        depends = '[]' if domain == 'SPEC' else '[REQ-SPEC-001]'
        content = (f'```yaml\nreq_id: {req_id}\nnode_type: FEATURE\nstatus: DRAFT\n'
                   f'depends_on: {depends}\ntest_refs: []\n```')
        snapshot['nodes'].append(dict(row, parent_id='root', content_md=content))
        index['nodes'].append(row)
    return snapshot, index
