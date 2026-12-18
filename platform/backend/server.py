"""Loopback workbench backed by an isolated SQLite profile."""
import json
import mimetypes
import shutil
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from contextlib import contextmanager
from urllib.parse import parse_qsl, unquote, urlsplit
from jsonschema import ValidationError
from contracts import ROOT
from provenance import CHANNEL
from leases import HOLDER, holder as lease_holder
from notices import collecting, error_body, header as notices_header
from file_assets import FileAssetError
from file_blob_store import BlobStoreError
from theme_bundles import ZIP_LIMIT, export_theme, import_theme

def make_handler(root=ROOT, *, data_dir, seed=False, profile=None, initialize=None, assembly=None):
    from workbench import Workbench
    root = Path(root).resolve()
    workbench = Workbench(root, data_dir, seed, **(assembly or {}))
    if initialize is not None:
        initialize(workbench)
    from component_lab import Preview
    preview = Preview(root, assembly, profile)
    packages = {}
    for entry in workbench.describe(include_inactive=True):
        folder = Path(entry.pop('dir'))
        packages[entry['id']] = (folder, entry)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send(self, status, data, content_type='application/json; charset=utf-8', headers=None):
            if not isinstance(data, bytes):
                data = json.dumps(data, ensure_ascii=False).encode('utf-8')
            self.send_response(status)
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            preview.touch()
            url = urlsplit(self.path)
            path = unquote(url.path)
            if path == '/api/health':
                return self.send(200, {'product': 'PlatPlus', 'phase': 'official',
                                       'version': '0.1.0', 'database': 'sqlite',
                                       **({'profile': profile} if profile else {})})
            if path == '/api/plugins':
                installed = workbench.installed_panes()
                return self.send(200, {'plugins': [entry for plugin_id, (_, entry) in packages.items() if plugin_id in installed]})
            if path.startswith('/api/'):
                with self.pane_request():
                    if path.startswith('/api/platform/files/'):
                        if not self.check_file_scope(path, write=False):
                            return
                        return self.read_file_asset(path.removeprefix('/api/platform/files/'), dict(parse_qsl(url.query)))
                    return self.run_official(workbench.read, path, dict(parse_qsl(url.query, keep_blank_values=True)))
            mounts = [('/platform/web/', root / 'platform/web')]+[
                ('/plugins/' + plugin_id + '/', folder) for plugin_id,(folder,_) in packages.items()]
            for prefix, folder in mounts:
                if path.startswith(prefix):
                    relative = path[len(prefix):]
                    # Serve front-end resources only, never plugin Python or private data.
                    if prefix.startswith('/plugins/') and not relative.startswith(('web/', 'assets/')):
                        return self.send(404, {'error': 'Not found'})
                    if prefix.startswith('/plugins/') and prefix.split('/')[2] not in workbench.installed_panes():
                        return self.send(404, {'error': 'Not found'})
                    return self.file(folder, relative)
            if path in ('/', '/index.html', '/app.mjs', '/styles.css'):
                return self.file(root / 'apps/workbench', 'index.html' if path == '/' else path[1:])
            return self.send(404, {'error': 'Not found'})

        def file(self, folder, relative):
            folder = folder.resolve()
            candidate = (folder / relative).resolve()
            if not candidate.is_relative_to(folder) or not candidate.is_file():
                return self.send(404, {'error': 'Not found'})
            media = 'text/javascript' if candidate.suffix == '.mjs' else mimetypes.guess_type(candidate.name)[0] or 'application/octet-stream'
            return self.send(200, candidate.read_bytes(), media)

        def reject_post(self, status, error):
            # Closing a socket with unread request bytes can reset it on Windows,
            # losing the denial response. Never parse or persist the rejected body.
            self.send(status, error)
            self.close_connection = True
            if self.headers.get('Transfer-Encoding') or self.headers.get('Expect'):
                return
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if 0 < size <= 1048576:
                    self.connection.settimeout(0.5)
                    self.rfile.read(size)
            except (ValueError, OSError):
                pass

        def do_POST(self):
            preview.touch()
            url = urlsplit(self.path)
            path = url.path
            if not path.startswith('/api/'):
                return self.send(404, {'error': 'Not found'})
            expected_origin = 'http://' + self.headers.get('Host', '')
            origin = self.headers.get('Origin')
            if origin is not None and origin != expected_origin:
                return self.reject_post(403, {'error': 'Origin not allowed'})
            if path.startswith('/api/platform/files/'):
                with self.pane_request():
                    if not self.check_file_scope(unquote(path), write=True):
                        return
            if path == '/api/platform/files/bundles/import':
                if origin != expected_origin or self.headers.get_content_type() != 'application/zip':
                    return self.reject_post(403, {'detail': 'Same-origin theme ZIP upload required'})
                try:
                    size = int(self.headers.get('Content-Length', '0'))
                    if not 0 < size <= ZIP_LIMIT or self.headers.get('Transfer-Encoding'):
                        return self.send(413, {'detail': '主题包大小无效'})
                    params = dict(parse_qsl(url.query))
                    if params.get('scope') != 'theme':
                        return self.send(400, {'detail': '请选择主题 ZIP'})
                    data = self.rfile.read(size)
                    if len(data) != size:
                        return self.send(400, {'detail': '主题包上传不完整'})
                    return self.send(200, import_theme(workbench.files, data, params.get('requestId')))
                except FileAssetError as error:
                    return self.send(error.status, {'detail': str(error)})
                except (ValueError, BlobStoreError) as error:
                    return self.send(400, {'detail': str(error)})
            if path == '/api/platform/files/upload':
                if origin != expected_origin or self.headers.get_content_type() != 'application/octet-stream':
                    return self.reject_post(403, {'error': 'Same-origin file upload required'})
                try:
                    length = int(self.headers.get('Content-Length', '0'))
                    result = workbench.files.import_stream(self.rfile, length,
                        unquote(self.headers.get('X-File-Name', 'attachment')), request_id=self.headers.get('X-Request-Id'))
                    return self.send(200, result)
                except FileAssetError as error:
                    return self.send(error.status, {'detail':str(error)})
                except ValueError as error:
                    return self.send(400, {'detail':str(error)})
            if self.headers.get_content_type() != 'application/json':
                return self.send(415, {'error': 'Expected application/json'})
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if size < 1 or size > 1048576:
                    return self.send(413, {'error': 'Invalid request size'})
                payload = json.loads(self.rfile.read(size).decode('utf-8'))
                if path == '/api/platform/files/initialize':
                    return self.send(200, workbench.files.initialize())
                if path.startswith('/api/platform/files/') and path.endswith('/release-pin'):
                    workbench.files.release_pin(path.split('/')[-2])
                    return self.send(200, {'released':True})
                if path.startswith('/api/platform/files/settings/'):
                    try:
                        result = workbench.files.save_setting(
                            unquote(path[len('/api/platform/files/settings/'):]),
                            payload.get('value'), payload.get('expectedRevision'),
                            asset_ids=payload.get('assetIds'), request_id=payload.get('requestId'))
                        return self.send(200, result)
                    except FileAssetError as error:
                        return self.send(error.status, {'detail':str(error), 'code': error.code})
                # Recorded with every write: the workbench page, or any other caller (ADR 0011).
                channel = 'page' if origin == expected_origin else 'api'
                token = CHANNEL.set(channel)
                try:
                    with self.pane_request(channel):
                        if path in ('/api/component-lab/workspace', '/api/component-lab/close'):
                            return self.run_official(preview.handle, path, workbench)
                        return self.run_official(workbench.write, path, payload)
                finally:
                    CHANNEL.reset(token)
            except FileAssetError as error:
                return self.send(error.status, {'detail':str(error)})
            except (ValueError, UnicodeDecodeError, ValidationError) as error:
                return self.send(400, {'error': 'Invalid input', 'detail': str(error).splitlines()[0][:200]})

        @contextmanager
        def pane_request(self, channel='page'):
            token = HOLDER.set(lease_holder(self.headers.get('X-PlatPlus-Plugin'),
                                            self.headers.get('X-PlatPlus-Instance'), channel))
            try:
                yield
            finally:
                HOLDER.reset(token)

        def check_file_scope(self, path, *, write):
            from access_guard import AccessDenied
            from plugin_host import NotFound
            try:
                workbench.guard_tool_route(path, write=write)
            except (AccessDenied, NotFound) as error:
                fail = self.reject_post if write else self.send
                fail(403, error_body(error, 403))
                return False
            return True

        def read_file_asset(self, resource, params):
            files = workbench.files
            if resource == 'status':
                return self.send(200, files.status())
            if resource == 'bundles/export':
                try:
                    key = params.get('key', 'official.system-theme.default')
                    if params.get('scope') != 'theme' or key not in ('official.system-theme.default', 'official.system-theme.library'):
                        return self.send(400, {'detail': '请选择要导出的主题'})
                    return self.send(200, export_theme(files, key, params.get('id')), 'application/zip',
                                     {'Content-Disposition': 'attachment; filename="workbench-theme.zip"'})
                except FileAssetError as error:
                    return self.send(error.status, {'detail': str(error)})
                except (ValueError, BlobStoreError, OSError) as error:
                    return self.send(400, {'detail': str(error)})
            if resource.startswith('settings/'):
                try:
                    return self.send(200, files.get_setting(resource[len('settings/'):]))
                except FileAssetError as error:
                    return self.send(error.status, {'detail':str(error)})
            try:
                asset, _, part = resource.partition('/')
                meta = files.metadata(asset)
                if part == 'content':
                    media = meta['mediaType']
                    inline = ('image/png','image/jpeg','image/gif','image/webp','video/mp4','video/webm','audio/mpeg','audio/ogg')
                    with files.content_path(asset).open('rb') as stream:
                        self.send_response(200)
                        self.send_header('Content-Type',media if media in inline else 'application/octet-stream')
                        self.send_header('Content-Length',str(meta['bytes']))
                        self.send_header('X-Content-Type-Options','nosniff')
                        self.send_header('Cache-Control','no-store')
                        if media not in inline:
                            self.send_header('Content-Disposition','attachment')
                        self.end_headers()
                        shutil.copyfileobj(stream,self.wfile)
                    return
                return self.send(200, meta) if not part else self.send(404, {'error':'Not found'})
            except FileAssetError as error:
                return self.send(error.status, {'detail':str(error)})

        def run_official(self, callback, path, payload):
            """Run a call; notices travel in X-PlatPlus-Notices, failures share one body format (ADR 0015)."""
            from workbench_plugins import ConflictError
            from plugin_host import NotFound
            from access_guard import AccessDenied
            from sqlite3 import IntegrityError
            with collecting() as items:
                try:
                    result = callback(path, payload)
                    value = notices_header(items)
                    if result is None:
                        return self.send(404, {'error': 'Not found'})
                    return self.send(200, result, headers={'X-PlatPlus-Notices': value} if value else None)
                except (ConflictError, IntegrityError) as error:
                    return self.send(409, error_body(error, 409))
                except NotFound as error:
                    return self.send(404, error_body(error, 404))
                except AccessDenied as error:
                    return self.send(403, error_body(error, 403))
                except FileAssetError as error:
                    return self.send(error.status, {'detail':str(error), 'code': 'invalid'})
                except ValidationError as error:
                    return self.send(400, {'detail':f'{error.json_path}: {error.message}', 'code': 'invalid'})
                except (ValueError, TypeError, KeyError) as error:
                    return self.send(400, error_body(error, 400))
    Handler.preview = preview
    return Handler

class WorkbenchServer(ThreadingHTTPServer):
    # A browser opens several connections at once for plugin modules and resources.
    request_queue_size = 64

    def server_close(self):
        self.RequestHandlerClass.preview.stop()
        super().server_close()


def create_server(port=18833, **options):
    return WorkbenchServer(('127.0.0.1', port), make_handler(**options))
