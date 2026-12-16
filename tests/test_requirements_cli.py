"""REQ-SPEC-009: exercise the documented requirements tools on independent copies."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'tooling'), str(ROOT / 'platform/backend')]
from requirements_core import update_metadata
from requirements_cli import DEMO, Tree, apply_live
from requirements_transfer import bundle_snapshot


class RequirementsCLITests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.copy = Path(temporary.name) / 'tree.json'
        snapshot = bundle_snapshot(json.loads(DEMO.read_bytes()), 'public-example')
        parent = next(row for row in snapshot['nodes'] if row.get('req_id') == 'REQ-DEMO-002')
        parent.update(title='[待定] REQ-DEMO-002 工具测试需求', status='OPEN',
                      content_md=update_metadata(parent['content_md'], status='OPEN'))
        self.initial = json.dumps(snapshot, ensure_ascii=False).encode('utf-8')
        self.copy.write_bytes(self.initial)

    def call(self, *args, error=None):
        result = subprocess.run([sys.executable, '-X', 'utf8', 'tooling/requirements_cli.py',
                                 '--file', str(self.copy), *map(str, args)],
                                cwd=ROOT, capture_output=True, encoding='utf-8', timeout=20)
        if error:
            self.assertEqual(result.returncode, 1)
            self.assertIn(error, result.stderr + result.stdout)
            return
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        return json.loads(result.stdout)

    def entry(self, command, question, number, text, **expect):
        return self.call(command, question, '--round', number, '--text', text, '--apply', **expect)

    def test_three_rounds_preserve_history_and_trace_a_split(self):
        question, requirement = 'Q-TEST-981', 'REQ-TEST-981'
        create = ('ask', 'REQ-DEMO-002', question, '--title', '导出覆盖范围',
                  '--text', '是否支持导出设置？')
        self.assertFalse(self.call(*create)['applied'])
        self.assertEqual(self.copy.read_bytes(), self.initial)
        self.call(*create, '--apply')
        summaries = self.call('list', 'REQ-DEMO-002', '--depth', 1)['nodes']
        self.assertTrue(all('content_md' not in row for row in summaries))
        details = self.call('list', 'REQ-DEMO-002', '--pending', '--body')['nodes']
        self.assertIn('是否支持导出设置？', next(row for row in details if row['req_id'] == question)['content_md'])
        self.entry('reply', question, 1, '会导出数据吗？')
        self.entry('respond', question, 1, '设置可以独立导出。')
        self.entry('next', question, 1, '是否只导出连接设置？')
        self.entry('reply', question, 1, '迟到的答复', error='轮次已变化')
        self.entry('reply', question, 2, '可只包含启用状态，先看边界。')
        self.entry('respond', question, 2, '文件可以只含连接编号和启用状态。')
        self.entry('next', question, 2, '是否支持导出设置？', error='已有这一轮问题')
        self.entry('next', question, 2, '是否确认把启用状态单独导出？')
        self.entry('reply', question, 3, '确认。')
        self.entry('respond', question, 3, '按此验收。')
        self.entry('resolve', question, 3, '导出连接编号和启用状态。')
        self.call('split', question, requirement, '--title', '导出连接启用状态',
                  '--text', '导出连接状态到 JSON。', '--acceptance', '打开文件可读到原始状态。', '--apply')
        previous = self.call('show', question)
        self.assertEqual(previous['status'], 'CLOSED')
        self.assertEqual(previous['metadata']['target_req'], requirement)
        self.assertIn('会导出数据吗？', previous['content_md'])
        self.assertIn('可只包含启用状态，先看边界。', previous['content_md'])
        latest = self.call('show', question, '--latest')
        self.assertEqual(latest['latest_round']['number'], 3)
        self.assertEqual(latest['conclusion'], '导出连接编号和启用状态。')
        self.assertNotIn('content_md', latest)
        self.assertEqual(self.call('show', requirement)['metadata']['origin_question'], question)
        self.assertTrue(self.call('check')['ok'])
        self.call('delete', question, '--archive', self.copy.with_suffix('.archive'), error='仍引用')

    def test_absorb_and_explicitly_archive_a_question(self):
        question, parent = 'Q-TEST-982', 'REQ-DEMO-002'
        self.call('ask', parent, question, '--title', '是否显示来源', '--text', '显示来源名吗？', '--apply')
        self.entry('reply', question, 1, '选 A，显示来源名。')
        self.entry('respond', question, 1, '记录这个决定。')
        self.entry('resolve', question, 1, '显示来源名。')
        self.call('close', question, '--as', 'absorbed', '--apply')
        self.assertIn('显示来源名。', self.call('show', parent)['content_md'])
        archive = self.copy.with_suffix('.archive')
        self.call('delete', question, '--archive', archive, '--apply')
        self.assertIn('选 A，显示来源名。', json.loads(archive.read_bytes())['node']['content_md'])
        self.call('show', question, error='找不到')
        previous_body = self.call('show', parent)['content_md']
        self.call('summary', parent, '--text', '- 已确认：显示来源名。', '--apply')
        body = self.call('show', parent)['content_md']
        self.assertEqual(previous_body.split('## 当前总结')[0].rstrip(), body.split('## 当前总结')[0].rstrip())
        self.assertIn('### Q-TEST-982\n\n显示来源名。', body.split('## 已回收的问题', 1)[1])
        self.assertIn('- 已确认：显示来源名。', body)
        self.assertTrue(self.call('check')['ok'])

    def test_check_reports_multiple_node_format_errors(self):
        tree = json.loads(self.initial)
        ids = ('Q-DEMO-001', 'Q-DEMO-002')
        for row in tree['nodes']:
            if row.get('req_id') in ids:
                row['title'] = '[错误阶段] ' + row['title']
        self.copy.write_text(json.dumps(tree), encoding='utf-8')
        self.call('check', error=ids[0])
        self.call('check', error=ids[1])

    def test_settle_previews_and_absorbs_an_explicit_answer_in_two_changes(self):
        question, parent = 'Q-TEST-983', 'REQ-DEMO-002'
        self.call('ask', parent, question, '--title', '显示什么来源', '--text', '显示来源名吗？', '--apply')
        settle = ('settle', question, '--round', 1, '--text', '按答复展示来源名。', '--conclusion', '展示来源名。')
        self.call(*settle, error='明确答复')
        self.entry('reply', question, 1, '确认，展示来源名。')
        before = self.copy.read_bytes()
        self.call(*settle, '--user-reply', '另一条回复。', error='已有不同的用户回复')
        planned = self.call(*settle)
        self.assertEqual(len(planned['changes']), 2)
        self.assertEqual(self.copy.read_bytes(), before)
        self.call(*settle, '--apply')
        result = self.call('show', question, '--latest')
        self.assertEqual(result['status'], 'CLOSED')
        self.assertEqual(result['latest_round']['reply'], '确认，展示来源名。')
        self.assertIn('展示来源名。', self.call('show', parent)['content_md'])
        self.assertTrue(self.call('check')['ok'])

    def test_settle_can_record_the_answer_from_chat_in_the_same_save(self):
        question = 'Q-TEST-984'
        self.call('ask', 'REQ-DEMO-002', question, '--title', '显示来源', '--text', '显示来源名吗？', '--apply')
        self.call('settle', question, '--round', 1, '--user-reply', '选 A，要显示来源名。',
                  '--text', '按 A 处理。', '--conclusion', '显示来源名。', '--apply')
        result = self.call('show', question, '--latest')
        self.assertEqual(result['status'], 'CLOSED')
        self.assertEqual(result['latest_round']['reply'], '选 A，要显示来源名。')
        self.assertEqual(result['latest_round']['response'], '按 A 处理。')

    def test_live_writes_reuse_the_server_version_and_verify_once(self):
        snapshot = json.loads(self.initial)
        snapshot['source'] = 'http://requirements.test:18033'
        tree = Tree(snapshot)
        parent = tree.row('REQ-DEMO-002')
        child = tree.row('Q-DEMO-001')
        changes = [('content', row, {**row, 'content_md': row['content_md'] + '\n'}) for row in (parent, child)]
        edited = {row['node_id']: row for _, _, row in changes}
        final = {**snapshot, 'nodes': [edited.get(row['node_id'], row) for row in snapshot['nodes']]}
        first_version = '.'.join(['a' * 64, 'b' * 64])
        second_version = '.'.join(['c' * 64, 'd' * 64])
        with patch('requirements_cli.post', side_effect=[
                {'node': parent, 'version': first_version},
                {'node': changes[0][2], 'version': second_version},
                {'node': changes[1][2]}]) as post, patch('requirements_cli.load_snapshot', side_effect=[snapshot, final]) as load:
            self.assertEqual(len(apply_live(tree, changes)), 2)
        self.assertEqual([call.args[0] for call in post.call_args_list], ['tree-read', 'tree-save', 'tree-save'])
        self.assertEqual([call.args[1]['version'] for call in post.call_args_list[1:]], ['b' * 64, 'd' * 64])
        self.assertEqual([call.kwargs['server'] for call in post.call_args_list], [snapshot['source']] * 3)
        self.assertEqual([call.args[0] for call in load.call_args_list], [snapshot['source']] * 2)

    def test_live_write_conflict_reports_the_committed_step(self):
        snapshot = json.loads(self.initial)
        tree = Tree(snapshot)
        parent = tree.row('REQ-DEMO-002')
        child = tree.row('Q-DEMO-001')
        changes = [('content', row, {**row, 'content_md': row['content_md'] + '\n'}) for row in (parent, child)]
        with patch('requirements_cli.post', side_effect=[
                {'node': parent, 'version': 'a' * 64 + '.' + 'b' * 64},
                {'node': changes[0][2], 'version': 'c' * 64 + '.' + 'd' * 64},
                ValueError('tree-save HTTP 409')]) as post, patch('requirements_cli.load_snapshot', return_value=snapshot) as load:
            with self.assertRaisesRegex(ValueError, 'HTTP 409.*已应用：content ' + parent['node_id']):
                apply_live(tree, changes)
        self.assertEqual(post.call_count, 3)
        self.assertEqual(post.call_args.args[1]['version'], 'd' * 64)
        self.assertEqual(load.call_count, 1)
