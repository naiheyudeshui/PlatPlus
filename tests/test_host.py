import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'platform/backend'))
from server import create_server
from manifest_v2 import check_manifest, load_plugin


def sample_manifest():
    return {'format':'platplus/2', 'id':'fixture.legacy', 'version':'0.1.0', 'views':[{'name':'default'}]}

class HostTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.server = create_server(0, data_dir=Path(temporary.name), assembly={
            'plugins': ('plugins/official/mindmap',),
            'preset': {'bind': [], 'confirm': []},
        })
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True);cls.thread.start()
        cls.base=f'http://127.0.0.1:{cls.server.server_port}'
        cls.client=build_opener(ProxyHandler({}))
    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown();cls.server.server_close();cls.thread.join()
    def request(self,path,payload=None,headers=None):
        data=None if payload is None else json.dumps(payload).encode()
        req=Request(self.base+path,data=data,headers={'Content-Type':'application/json',**(headers or {})})
        try:
            with self.client.open(req,timeout=3) as r:return r.status,r.read(),r.headers
        except HTTPError as e:
            with e:return e.code,e.read(),e.headers
    def test_health_reports_sqlite(self):
        status,data,_=self.request('/api/health');self.assertEqual(status,200);self.assertEqual(json.loads(data)['database'], 'sqlite')
    def test_manifest_entry_and_css_are_served(self):
        status,data,_=self.request('/api/plugins');self.assertEqual(status,200)
        manifest=next(item for item in json.loads(data)['plugins'] if item['id']=='study.mindmap')
        self.assertEqual(manifest['entry'],'web/main.mjs')
        self.assertEqual(self.request('/plugins/'+manifest['id']+'/'+manifest['entry'])[0],200)
        self.assertEqual(self.request('/platform/web/pluginWorkspace.css')[0],200)
    def test_valid_call_and_invalid_inputs(self):
        call = {'plugin':'study.mindmap','function':'node.list','args':{}}
        status, data, _ = self.request('/api/v2/call',call)
        self.assertEqual(status,200)
        self.assertEqual(json.loads(data)['value']['nodes'], [])
        self.assertEqual(self.request('/api/v2/call',{**call,'function':'unknown'})[0],404)
        for payload in ({'root_id':4}, {'unknown':True}):
            with self.subTest(payload=payload):self.assertEqual(self.request('/api/v2/call',{**call,'args':payload})[0],400)
    def test_no_backend_private_files_or_path_escape(self):
        for path in ('/.git/config','/requirements.txt','/plugins/study.mindmap/backend/mindmap.py','/platform/web/%2e%2e/%2e%2e/README.md'):
            with self.subTest(path=path):self.assertEqual(self.request(path)[0],404)
    def test_cross_origin_call_is_rejected(self):
        self.assertEqual(self.request('/api/v2/call',{'plugin':'study.mindmap','function':'node.list'},{'Origin':'https://example.com'})[0],403)
    def test_plugins_and_their_help_are_served(self):
        status,data,_=self.request('/api/plugins');self.assertEqual(status,200)
        plugins = {item['id']: item for item in json.loads(data)['plugins']}
        self.assertEqual(set(plugins), {'study.mindmap', 'system.help'})
        self.assertEqual(plugins['study.mindmap']['format'], 'platplus/2')
        status,data,_=self.request('/api/manuals/context?plugin=study.mindmap&target=nodeCard');self.assertEqual(status,200)
        self.assertTrue(json.loads(data)['chapters'])
    def test_missing_entry_is_rejected(self):
        manifest=sample_manifest()
        with tempfile.TemporaryDirectory() as temporary:
            folder=Path(temporary);(folder/'plugin.json').write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError,'web/main.mjs'):load_plugin(folder)
    def test_removed_fields_are_not_silently_accepted(self):
        manifest=sample_manifest()
        for field,value in (('capabilities',{'requires':{'host.data':'^1.0.0'}}),('entry',{'browser':'web/main.mjs'}),
                            ('name','Hello'),('contributes',{})):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as temporary:
                folder=Path(temporary);(folder/'web').mkdir();(folder/'web/main.mjs').write_text('')
                (folder/'plugin.json').write_text(json.dumps({**manifest,field:value}))
                with self.assertRaisesRegex(ValueError,field):load_plugin(folder)

    def test_old_format_is_rejected_by_the_host(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'plugin.json').write_text(json.dumps({**sample_manifest(), 'format': 'platplus/1'}))
            with self.assertRaisesRegex(ValueError, r'plugin\.json.*platplus/2'):
                load_plugin(root)

    def test_px_manifest_rejects_non_pixel_conditions_and_invalid_ranges(self):
        manifest = sample_manifest()
        manifest["views"] = [{"name": "compact", "when": {"widthBelowPx": 480}}, {"name": "standard"}]
        option = manifest['views'][0]
        option['when'] = {'minWidthPx': 0, 'widthBelowPx': 360.25, 'minHeightPx': 200.5,
                          'heightBelowPx': 500, 'orientation': 'portrait'}
        check_manifest(manifest)
        for when, message in (
            ({'maxCols': 7}, r'when.*maxCols'),
            ({'minRows': 2}, r'when.*minRows'),
            ({'minCols': 3}, r'when.*minCols'),
            ({'maxRows': 5}, r'when.*maxRows'),
            ({'widthBelowPx': '360px'}, r'when\.widthBelowPx'),
            ({'minWidthPx': 360, 'widthBelowPx': 360}, r'when\.widthBelowPx.*minWidthPx'),
            ({'minHeightPx': 400, 'heightBelowPx': 300}, r'when\.heightBelowPx.*minHeightPx'),
            ({'minWidthPx': float('nan')}, r'when\.minWidthPx'),
            ({'widthBelowPx': float('inf')}, r'when\.widthBelowPx'),
        ):
            with self.subTest(when=when):
                option['when'] = when
                with self.assertRaisesRegex(ValueError, message):
                    check_manifest(manifest)

    def test_only_the_last_view_is_the_unconditional_fallback(self):
        manifest = sample_manifest()
        manifest["views"] = [{"name": "compact", "when": {"widthBelowPx": 480}}, {"name": "standard"}]
        conditional, fallback = manifest['views']
        fallback['when'] = {'widthBelowPx': 400}
        with self.assertRaisesRegex(ValueError, r'views\[1\]'):
            check_manifest(manifest)
        del fallback['when'], conditional['when']
        with self.assertRaisesRegex(ValueError, r'views\[0\]'):
            check_manifest(manifest)
        manifest['views'] = [{'name': 'board', 'when': {'widthBelowPx': 300}}, {'name': 'board'}]
        check_manifest(manifest)

if __name__=='__main__':unittest.main()
