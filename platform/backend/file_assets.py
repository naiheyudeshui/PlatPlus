"""Workspace-scoped file metadata, references, settings and conservative lifecycle."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
import time
import uuid

from file_blob_store import FileBlobStore, BlobStoreError, DEFAULT_MAX_BYTES

_LOCKS = {}
_LOCKS_GUARD = threading.Lock()
_KEY = re.compile(r"[A-Za-z0-9_.:-]{1,128}\Z")


SNIFF_BYTES = 64
MP4_BRANDS = (b"isom", b"iso2", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"dash", b"M4V ", b"MSNV")


def sniff_media_type(head: bytes) -> str:
    """Media type from the content signature only; the caller's MIME is never trusted.

    Screen recordings (WebM from MediaRecorder, MP4) are recognised so that
    feedback and other video consumers can accept them; anything unknown
    stays application/octet-stream.
    """
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if head.startswith(b"%PDF-"):
        return "application/pdf"
    if head.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in head[:SNIFF_BYTES]:
        return "video/webm"
    if head[4:8] == b"ftyp" and head[8:12] in MP4_BRANDS:
        return "video/mp4"
    return "application/octet-stream"


class FileAssetError(ValueError):
    def __init__(self, message, status=400, code="invalid_file_request"):
        super().__init__(message)
        self.status = status
        self.code = code


def canonical_asset_id(value):
    try:
        result = str(uuid.UUID(str(value)))
    except (ValueError, TypeError, AttributeError) as exc:
        raise FileAssetError("invalid asset identity") from exc
    if result != value:
        raise FileAssetError("asset identity must be a canonical UUID")
    return result


def _json(value):
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (ValueError, TypeError, RecursionError) as exc:
        raise FileAssetError("value must be finite, acyclic JSON") from exc


class FileAssets:
    def __init__(self, db_path, root=None, workspace_id="default", connection_factory=None,
                 max_bytes=DEFAULT_MAX_BYTES):
        self.db_path = Path(db_path).absolute()
        self.root = Path(root).absolute() if root else self.db_path.with_suffix(".files")
        self.workspace_id = str(workspace_id)
        if not self.workspace_id or len(self.workspace_id) > 128:
            raise FileAssetError("invalid trusted workspace")
        self.connection_factory = connection_factory
        self.max_bytes = max_bytes
        self.blob_store = FileBlobStore(self.root)
        with _LOCKS_GUARD:
            self.maintenance_lock = _LOCKS.setdefault(str(self.db_path.resolve()).casefold(), threading.RLock())

    def connect(self):
        connection = self.connection_factory() if self.connection_factory else sqlite3.connect(self.db_path, timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        return connection

    @contextmanager
    def transaction(self):
        with self.maintenance_lock:
            self._require_initialized()
            connection = self.connect()
            try:
                connection.execute("BEGIN IMMEDIATE")
                yield connection
                connection.commit()
            except BaseException:
                connection.rollback()
                raise
            finally:
                connection.close()

    def status(self):
        result = {"initialized": False, "workspaceId": self.workspace_id,
                  "maxFileBytes": self.max_bytes, "storageLocation": "current-library-host"}
        if not self.db_path.is_file():
            return result
        connection = sqlite3.connect(self.db_path.as_uri() + "?mode=ro", uri=True)
        try:
            if not connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wb_file_library'").fetchone():
                return result
            row = connection.execute("SELECT library_uuid FROM wb_file_library WHERE singleton=1").fetchone()
            if not row:
                return result
            self.blob_store.verify_identity(row[0])
            return dict(result, initialized=True, libraryId=row[0])
        except BlobStoreError as exc:
            raise FileAssetError(str(exc), 409, "storage_root_mismatch") from exc
        finally:
            connection.close()

    def _require_initialized(self):
        status = self.status()
        if not status["initialized"]:
            raise FileAssetError("initialize file storage explicitly before use", 409, "storage_not_initialized")
        return status

    def initialize(self):
        with self.maintenance_lock:
            if self.status()["initialized"]:
                self._finish_initialization_journal(self.status()["libraryId"])
                return self.status()
            if not self.db_path.parent.is_dir():
                raise FileAssetError("database parent does not exist")
            connection = self.connect()
            root_existed = self.root.exists()
            cleanup_allowed = not root_existed or (self.root.is_dir() and not any(self.root.iterdir()))
            created_identity = None
            try:
                connection.execute("BEGIN IMMEDIATE")
                statements = [
                    "CREATE TABLE IF NOT EXISTS wb_file_library(singleton INTEGER PRIMARY KEY CHECK(singleton=1),library_uuid TEXT NOT NULL)",
                    "CREATE TABLE IF NOT EXISTS wb_file_blob(sha256 TEXT PRIMARY KEY,bytes INTEGER NOT NULL CHECK(bytes>=0))",
                    "CREATE TABLE IF NOT EXISTS wb_file_asset(asset_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,sha256 TEXT NOT NULL REFERENCES wb_file_blob(sha256),media_type TEXT NOT NULL,name TEXT NOT NULL,created_at REAL NOT NULL,revision INTEGER NOT NULL DEFAULT 1,state TEXT NOT NULL DEFAULT 'active')",
                    "CREATE INDEX IF NOT EXISTS wb_file_asset_workspace ON wb_file_asset(workspace_id)",
                    "CREATE TABLE IF NOT EXISTS wb_file_reference_owner(workspace_id TEXT NOT NULL,owner_kind TEXT NOT NULL,owner_id TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(workspace_id,owner_kind,owner_id))",
                    "CREATE TABLE IF NOT EXISTS wb_file_reference(workspace_id TEXT NOT NULL,owner_kind TEXT NOT NULL,owner_id TEXT NOT NULL,asset_id TEXT NOT NULL REFERENCES wb_file_asset(asset_id),PRIMARY KEY(workspace_id,owner_kind,owner_id,asset_id))",
                    "CREATE TABLE IF NOT EXISTS wb_file_pin(pin_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,asset_id TEXT NOT NULL REFERENCES wb_file_asset(asset_id),reason TEXT NOT NULL,expires_at REAL NOT NULL)",
                    "CREATE TABLE IF NOT EXISTS wb_storage_job(workspace_id TEXT NOT NULL,request_id TEXT NOT NULL,kind TEXT NOT NULL,fingerprint TEXT NOT NULL,result_json TEXT NOT NULL,created_at REAL NOT NULL,PRIMARY KEY(workspace_id,request_id))",
                    "CREATE TABLE IF NOT EXISTS wb_file_setting(workspace_id TEXT NOT NULL,key TEXT NOT NULL,value_json TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(workspace_id,key))",
                    "CREATE TABLE IF NOT EXISTS wb_external_reference(reference_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,kind TEXT NOT NULL,source_device TEXT NOT NULL,handle TEXT NOT NULL,created_at REAL NOT NULL)",
                ]
                for statement in statements:
                    connection.execute(statement)
                row = connection.execute("SELECT library_uuid FROM wb_file_library WHERE singleton=1").fetchone()
                library_id = row[0] if row else str(uuid.uuid4())
                if not row and self.root.exists() and any(self.root.iterdir()):
                    recovered = self._pending_initialization()
                    if recovered is None:
                        raise FileAssetError("existing root has no matching database identity; explicit recovery required", 409, "storage_root_mismatch")
                    library_id = recovered
                if not row and cleanup_allowed:
                    created_identity = library_id
                if self._pending_initialization() == library_id:
                    # The journal is bound to this exact DB path, never another library.
                    marker = self.root / "storage.json"
                    if not marker.exists():
                        raw = _json({"format": "workbench.files/v1", "libraryId": library_id}).encode()
                        with marker.open("xb") as target:
                            target.write(raw)
                            target.flush()
                            os.fsync(target.fileno())
                    self.blob_store.verify_identity(library_id)
                else:
                    self.blob_store.initialize(library_id, self._database_identity())
                connection.execute("INSERT OR IGNORE INTO wb_file_library VALUES(1,?)", (library_id,))
                connection.commit()
                created_identity = None
                self._finish_initialization_journal(library_id)
            except BlobStoreError as exc:
                if created_identity:
                    self.blob_store.rollback_empty_initialization(created_identity, not root_existed)
                connection.rollback()
                raise FileAssetError(str(exc), 409, "storage_root_mismatch") from exc
            except BaseException:
                if created_identity:
                    self.blob_store.rollback_empty_initialization(created_identity, not root_existed)
                connection.rollback()
                raise
            finally:
                connection.close()
            return self.status()

    def _database_identity(self):
        return hashlib.sha256(str(self.db_path.resolve()).casefold().encode("utf-8")).hexdigest()

    def _pending_initialization(self):
        journal = self.blob_store._safe(self.root / "recovery" / "initialize.json")
        if not journal.is_file() or journal.stat().st_size > 4096:
            return None
        try:
            value = json.loads(journal.read_text(encoding="utf-8"))
            library_id = canonical_asset_id(value.get("libraryId"))
            if value.get("format") != "workbench.files-init/v1" or value.get("databaseIdentity") != self._database_identity():
                return None
            objects = self.blob_store._safe(self.root / "objects" / "sha256")
            if objects.exists() and any(objects.iterdir()):
                return None
            return library_id
        except (OSError, ValueError):
            return None

    def _finish_initialization_journal(self, library_id):
        try:
            if self._pending_initialization() == library_id:
                (self.root / "recovery" / "initialize.json").unlink(missing_ok=True)
        except OSError:
            # A stale completed journal is safe and may be removed on explicit retry.
            pass

    @staticmethod
    def _asset(row):
        return {"assetId": row["asset_id"], "sha256": row["sha256"], "bytes": row["bytes"],
                "mediaType": row["media_type"], "name": row["name"],
                "url": "/api/platform/files/" + row["asset_id"] + "/content", "revision": row["revision"]}

    def _metadata(self, connection, asset_id):
        canonical_asset_id(asset_id)
        row = connection.execute("SELECT a.*,b.bytes FROM wb_file_asset a JOIN wb_file_blob b USING(sha256) WHERE a.asset_id=? AND a.workspace_id=? AND a.state='active'", (asset_id, self.workspace_id)).fetchone()
        if row is None:
            raise FileAssetError("asset not found in current workspace", 404, "asset_not_found")
        return self._asset(row)

    def metadata(self, asset_id):
        self._require_initialized()
        connection = self.connect()
        try:
            return self._metadata(connection, asset_id)
        finally:
            connection.close()

    def asset_listing(self, conn=None):
        self._require_initialized()
        connection = conn or self.connect()
        try:
            rows = connection.execute("SELECT a.*,b.bytes FROM wb_file_asset a JOIN wb_file_blob b USING(sha256) WHERE a.workspace_id=? AND a.state='active' ORDER BY a.asset_id", (self.workspace_id,))
            return [self._asset(row) for row in rows]
        finally:
            if conn is None:
                connection.close()

    def content_path(self, asset_id):
        asset = self.metadata(asset_id)
        path = self.blob_store.path_for(asset["sha256"])
        if not path.is_file() or path.stat().st_size != asset["bytes"]:
            raise FileAssetError("asset object is missing or damaged", 409, "asset_unavailable")
        return path

    def _replay(self, connection, request_id, kind, fingerprint):
        if request_id is None:
            return None
        if not isinstance(request_id, str) or not _KEY.fullmatch(request_id):
            raise FileAssetError("invalid request id")
        row = connection.execute("SELECT * FROM wb_storage_job WHERE workspace_id=? AND request_id=?", (self.workspace_id, request_id)).fetchone()
        if row:
            if row["kind"] != kind or row["fingerprint"] != fingerprint:
                raise FileAssetError("request id was already used for different content", 409, "request_conflict")
            return json.loads(row["result_json"])

    def _receipt(self, connection, request_id, kind, fingerprint, result):
        if request_id:
            connection.execute("INSERT INTO wb_storage_job VALUES(?,?,?,?,?,?)", (self.workspace_id, request_id, kind, fingerprint, _json(result), time.time()))

    def add_asset(self, conn, digest, length, name, media_type, asset_id=None):
        self.blob_store.verify(digest, length)
        if not isinstance(media_type, str) or not re.fullmatch(r"[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+", media_type):
            raise FileAssetError("invalid media type")
        asset_id = canonical_asset_id(asset_id or str(uuid.uuid4()))
        name = str(name).replace("\\", "/").split("/")[-1]
        name = "".join(char for char in name if ord(char) >= 32 and ord(char) != 127)[:255] or "file"
        conn.execute("INSERT OR IGNORE INTO wb_file_blob VALUES(?,?)", (digest, length))
        if conn.execute("SELECT bytes FROM wb_file_blob WHERE sha256=?", (digest,)).fetchone()[0] != length:
            raise FileAssetError("object size conflicts with metadata", 409)
        conn.execute("INSERT INTO wb_file_asset(asset_id,workspace_id,sha256,media_type,name,created_at) VALUES(?,?,?,?,?,?)", (asset_id, self.workspace_id, digest, media_type, name, time.time()))
        return self._metadata(conn, asset_id)

    def import_stream(self, stream, length, filename, media_type="application/octet-stream", request_id=None):
        with self.maintenance_lock:
            self._require_initialized()
            if request_id is not None and (not isinstance(request_id, str) or not _KEY.fullmatch(request_id)):
                raise FileAssetError("invalid request id")
            try:
                blob = self.blob_store.publish_stream(stream, length, self.max_bytes)
                # Trust signatures for browser-inline types, never the caller's MIME.
                with blob["path"].open("rb") as source:
                    head = source.read(SNIFF_BYTES)
                detected = sniff_media_type(head)
                fingerprint = hashlib.sha256(_json([blob["sha256"], length, str(filename)]).encode()).hexdigest()
                with self.transaction() as conn:
                    replay = self._replay(conn, request_id, "upload", fingerprint)
                    if replay:
                        return dict(replay, replayed=True)
                    asset = self.add_asset(conn, blob["sha256"], length, filename, detected)
                    conn.execute("INSERT INTO wb_file_pin VALUES(?,?,?,?,?)", ("draft:" + asset["assetId"], self.workspace_id, asset["assetId"], "draft", time.time() + 86400))
                    result = {"asset": asset, "replayed": False}
                    self._receipt(conn, request_id, "upload", fingerprint, result)
                    return result
            except BlobStoreError as exc:
                status = 413 if "limit" in str(exc) else 400
                raise FileAssetError(str(exc), status, "file_import_failed") from exc

    def replace_references(self, conn, owner_kind, owner_id, asset_ids, expected_revision=None):
        if not _KEY.fullmatch(str(owner_kind)) or not owner_id or len(str(owner_id)) > 512:
            raise FileAssetError("invalid reference owner")
        if not isinstance(asset_ids, (list, tuple, set)) or any(not isinstance(item, str) for item in asset_ids):
            raise FileAssetError("asset references must be a list of UUID strings")
        asset_ids = sorted(set(asset_ids))
        if len(asset_ids) > 10000:
            raise FileAssetError("too many file references")
        for asset_id in asset_ids:
            self._metadata(conn, asset_id)
        owner = (self.workspace_id, str(owner_kind), str(owner_id))
        row = conn.execute("SELECT revision FROM wb_file_reference_owner WHERE workspace_id=? AND owner_kind=? AND owner_id=?", owner).fetchone()
        revision = row[0] if row else 0
        if expected_revision is not None and expected_revision != revision:
            raise FileAssetError("reference revision changed", 409, "revision_conflict")
        conn.execute("DELETE FROM wb_file_reference WHERE workspace_id=? AND owner_kind=? AND owner_id=?", owner)
        conn.executemany("INSERT INTO wb_file_reference VALUES(?,?,?,?)", [(*owner, asset_id) for asset_id in asset_ids])
        conn.execute("INSERT INTO wb_file_reference_owner VALUES(?,?,?,?) ON CONFLICT(workspace_id,owner_kind,owner_id) DO UPDATE SET revision=excluded.revision", (*owner, revision + 1))
        from file_unit_resources import synchronize_owner
        synchronize_owner(conn, *owner)
        return revision + 1

    def usage(self, asset_id):
        """Report registered consumers without creating tables or claiming GC safety."""
        self._require_initialized()
        conn = self.connect()
        try:
            conn.execute("BEGIN")
            asset = self._metadata(conn, asset_id)
            from file_unit_resources import usage
            report = usage(conn, self.workspace_id, asset_id)
            pins = [dict(row) for row in conn.execute("SELECT reason,expires_at AS expiresAt FROM wb_file_pin WHERE workspace_id=? AND asset_id=? AND expires_at>? ORDER BY expires_at LIMIT 1001", (self.workspace_id, asset_id, time.time()))]
            return dict(report, asset=asset, pins=pins[:1000], truncated=report["truncated"] or len(pins)>1000)
        finally:
            conn.close()

    def reference_audit(self):
        from file_reference_audit import preview
        return preview(self)

    def rebuild_references(self, token, request_id):
        from file_reference_audit import rebuild
        return rebuild(self, token, request_id)

    def preview_workspace_migration(self, config_id):
        from file_workspace_migration import preview
        return preview(self, config_id)

    def migrate_workspace(self, config_id, token, request_id):
        from file_workspace_migration import adopt
        return adopt(self, config_id, token, request_id)

    def get_setting(self, key):
        if not isinstance(key, str) or not _KEY.fullmatch(key):
            raise FileAssetError("invalid setting key")
        self._require_initialized()
        conn = self.connect()
        try:
            row = conn.execute("SELECT value_json,revision FROM wb_file_setting WHERE workspace_id=? AND key=?", (self.workspace_id, key)).fetchone()
            return {"key": key, "value": json.loads(row[0]) if row else None, "revision": row[1] if row else 0}
        finally:
            conn.close()

    def save_setting(self, key, value, expected_revision, asset_ids=None, request_id=None):
        if not isinstance(key, str) or not _KEY.fullmatch(key):
            raise FileAssetError("invalid setting key")
        if isinstance(expected_revision, bool) or not isinstance(expected_revision, int) or expected_revision < 0:
            raise FileAssetError("expectedRevision is required")
        if key == "official.system-theme.library":
            from theme_library import validate
            try:
                validate(value)
            except ValueError as error:
                raise FileAssetError(str(error)) from error
        raw = _json(value)
        if len(raw.encode("utf-8")) > 1024 * 1024:
            raise FileAssetError("setting exceeds size limit", 413)
        if asset_ids is not None and (not isinstance(asset_ids, list) or any(not isinstance(item, str) for item in asset_ids)):
            raise FileAssetError("assetIds must be a list of UUID strings")
        refs = set(asset_ids or [])
        def extract(node, depth=0):
            if depth > 64:
                raise FileAssetError("setting nesting exceeds supported depth")
            if isinstance(node, dict):
                if node.get("kind") == "asset":
                    refs.add(canonical_asset_id(node.get("assetId")))
                image = node.get("image")
                if isinstance(image, dict) and image.get("assetId") is not None:
                    refs.add(canonical_asset_id(image["assetId"]))
                for child in node.values():
                    extract(child, depth + 1)
            elif isinstance(node, list):
                for child in node:
                    extract(child, depth + 1)
        extract(value)
        refs = sorted(refs)
        fingerprint = hashlib.sha256(_json([key, value, expected_revision, refs]).encode()).hexdigest()
        with self.transaction() as conn:
            replay = self._replay(conn, request_id, "setting", fingerprint)
            if replay:
                return replay
            row = conn.execute("SELECT revision FROM wb_file_setting WHERE workspace_id=? AND key=?", (self.workspace_id, key)).fetchone()
            revision = row[0] if row else 0
            if revision != expected_revision:
                raise FileAssetError("setting changed; reload before saving", 409, "revision_conflict")
            self.replace_references(conn, "setting", key, refs)
            conn.execute("INSERT INTO wb_file_setting VALUES(?,?,?,?) ON CONFLICT(workspace_id,key) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision", (self.workspace_id, key, raw, revision + 1))
            if key == "plugin.official.mermaid-designer.documents":
                from mermaid_units import synchronize
                try:
                    synchronize(conn, self.workspace_id, value)
                except ValueError as error:
                    raise FileAssetError(str(error)) from error
            for asset_id in refs:
                conn.execute("DELETE FROM wb_file_pin WHERE pin_id=? AND workspace_id=?", ("draft:" + asset_id, self.workspace_id))
            result = {"key": key, "value": value, "revision": revision + 1}
            self._receipt(conn, request_id, "setting", fingerprint, result)
            return result

    def release_pin(self, asset_id):
        with self.transaction() as conn:
            self._metadata(conn, asset_id)
            conn.execute("DELETE FROM wb_file_pin WHERE pin_id=? AND workspace_id=?", ("draft:" + asset_id, self.workspace_id))
        return {"released": True, "assetId": asset_id}

    def gc_preview(self):
        """No physical deletion until legacy dependency extraction is complete."""
        self._require_initialized()
        conn = self.connect()
        try:
            rows = conn.execute("SELECT a.asset_id FROM wb_file_asset a WHERE a.workspace_id=? AND NOT EXISTS(SELECT 1 FROM wb_file_reference r WHERE r.asset_id=a.asset_id) AND NOT EXISTS(SELECT 1 FROM wb_file_pin p WHERE p.asset_id=a.asset_id AND p.expires_at>?)", (self.workspace_id, time.time()))
            unreferenced = [row[0] for row in rows]
            known = {row[0] for row in conn.execute("SELECT sha256 FROM wb_file_blob")}
            orphaned = []
            objects_root = self.blob_store._safe(self.root / "objects" / "sha256")
            if objects_root.is_dir():
                for directory in objects_root.iterdir():
                    self.blob_store._safe(directory)
                    if directory.is_dir():
                        for path in directory.iterdir():
                            self.blob_store._safe(path)
                            if path.is_file() and re.fullmatch(r"[0-9a-f]{64}", path.name) and path.name not in known:
                                orphaned.append(path.name)
            return {"deletionEnabled": False, "blockedReasons": ["dependency-reconciliation-required"],
                    "unreferencedAssetIds": unreferenced, "orphanBlobSha256": sorted(orphaned), "deleted": 0}
        finally:
            conn.close()
