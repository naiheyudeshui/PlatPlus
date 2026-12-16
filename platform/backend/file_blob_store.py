"""Immutable, content-addressed storage for user files (never package assets)."""
from __future__ import annotations

import hashlib
import errno
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import time

CHUNK_BYTES = 1024 * 1024
DEFAULT_MAX_BYTES = 256 * 1024 * 1024
_DIGEST = re.compile(r"[0-9a-f]{64}\Z")


class BlobStoreError(ValueError):
    pass


class FileBlobStore:
    def __init__(self, root):
        self.root = Path(root).absolute()

    def _safe(self, path):
        path = Path(path)
        # Reject symlinks/reparse redirection, including existing ancestors.
        for part in (path, *path.parents):
            if part.is_symlink() or (hasattr(part, "is_junction") and part.is_junction()):
                raise BlobStoreError("file storage contains a redirected path")
        try:
            path.resolve().relative_to(self.root.resolve())
        except ValueError as exc:
            raise BlobStoreError("file path escapes storage root") from exc
        return path

    def _publish(self, staged_path, destination):
        """Publish a complete file without clobbering another writer's file.

        Android can deny hard links even inside an app's private storage.
        Windows rename already refuses an existing destination. POSIX rename
        needs a shared advisory lock around its existence check: every publisher
        locks the same staging directory inode, with no persistent lock sidecar
        or stale lock after a process exits. Readers only see complete files.
        """
        staged_path, destination = self._safe(staged_path), self._safe(destination)
        if os.name == "nt":
            os.rename(staged_path, destination)
            return
        import fcntl

        descriptor = os.open(self._safe(self.root / "staging"),
                             os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            deadline = time.monotonic() + 8
            while True:
                try:
                    fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise BlobStoreError("file storage publication is busy; retry later") from None
                    time.sleep(0.025)
            if os.path.lexists(destination):
                raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), str(destination))
            os.rename(staged_path, destination)
        finally:
            # Closing also releases flock, including on an exception.
            os.close(descriptor)

    def initialize(self, library_id, initialization_owner=None):
        self._safe(self.root)
        marker = self.root / "storage.json"
        if marker.exists():
            return self.verify_identity(library_id)
        if self.root.exists() and any(self.root.iterdir()):
            raise BlobStoreError("unrecognized nonempty file root; explicit recovery required")
        self.root.mkdir(parents=True, exist_ok=True)
        for name in ("objects/sha256", "staging", "cache", "recovery"):
            (self.root / name).mkdir(parents=True, exist_ok=True)
        if initialization_owner:
            journal = self.root / "recovery" / "initialize.json"
            journal_raw = json.dumps({"format": "workbench.files-init/v1", "libraryId": library_id,
                                      "databaseIdentity": initialization_owner}).encode("utf-8")
            with journal.open("xb") as target:
                target.write(journal_raw)
                target.flush()
                os.fsync(target.fileno())
        raw = json.dumps({"format": "workbench.files/v1", "libraryId": library_id}).encode("utf-8")
        descriptor, temporary = tempfile.mkstemp(prefix="identity-", dir=self.root / "staging")
        try:
            with os.fdopen(descriptor, "wb") as target:
                target.write(raw)
                target.flush()
                os.fsync(target.fileno())
            try:
                self._publish(temporary, marker)
            except FileExistsError:
                self.verify_identity(library_id)
        finally:
            Path(temporary).unlink(missing_ok=True)

    def rollback_empty_initialization(self, library_id, remove_root=False):
        """Undo only an identity just created by this initialization attempt."""
        marker = self._safe(self.root / "storage.json")
        if marker.exists():
            self.verify_identity(library_id)
            # A published object makes this a recovery operation, not empty init.
            objects = self._safe(self.root / "objects" / "sha256")
            if objects.exists() and any(objects.iterdir()):
                return
            marker.unlink()
        journal = self._safe(self.root / "recovery" / "initialize.json")
        if journal.exists():
            try:
                value = json.loads(journal.read_text(encoding="utf-8"))
                if value.get("libraryId") == library_id:
                    journal.unlink()
            except (OSError, ValueError):
                pass
        for name in ("objects/sha256", "objects", "staging", "cache", "recovery"):
            try:
                self._safe(self.root / name).rmdir()
            except OSError:
                pass
        if remove_root:
            try:
                self.root.rmdir()
            except OSError:
                pass

    def verify_identity(self, library_id):
        marker = self._safe(self.root / "storage.json")
        try:
            if marker.stat().st_size > 4096:
                raise BlobStoreError("invalid file root identity")
            value = json.loads(marker.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise BlobStoreError("file root identity is missing or invalid") from exc
        if value != {"format": "workbench.files/v1", "libraryId": library_id}:
            raise BlobStoreError("file root belongs to another library")
        return value

    def path_for(self, digest):
        if not isinstance(digest, str) or not _DIGEST.fullmatch(digest):
            raise BlobStoreError("invalid SHA-256")
        return self._safe(self.root / "objects" / "sha256" / digest[:2] / digest)

    def verify(self, digest, expected_bytes=None):
        path = self.path_for(digest)
        if not path.is_file() or (expected_bytes is not None and path.stat().st_size != expected_bytes):
            raise BlobStoreError("file object is missing or has an invalid size")
        checksum = hashlib.sha256()
        with path.open("rb") as source:
            while True:
                data = source.read(CHUNK_BYTES)
                if not data:
                    break
                checksum.update(data)
        if checksum.hexdigest() != digest:
            raise BlobStoreError("file object checksum mismatch")
        return path

    def publish_stream(self, stream, length, max_bytes=DEFAULT_MAX_BYTES):
        if isinstance(length, bool) or not isinstance(length, int) or length < 0 or length > max_bytes:
            raise BlobStoreError("file size exceeds upload limit or is invalid")
        staging = self._safe(self.root / "staging")
        if not staging.is_dir():
            raise BlobStoreError("file storage is not initialized")
        if shutil.disk_usage(self.root).free < length + CHUNK_BYTES:
            raise BlobStoreError("insufficient free space for file")
        checksum = hashlib.sha256()
        descriptor, temporary = tempfile.mkstemp(prefix="upload-", dir=staging)
        staged_path = Path(temporary)
        try:
            with os.fdopen(descriptor, "wb") as target:
                remaining = length
                while remaining:
                    data = stream.read(min(CHUNK_BYTES, remaining))
                    if not isinstance(data, bytes) or not data:
                        raise BlobStoreError("upload ended before declared Content-Length")
                    if len(data) > remaining:
                        raise BlobStoreError("upload stream exceeded requested read size")
                    checksum.update(data)
                    target.write(data)
                    remaining -= len(data)
                target.flush()
                os.fsync(target.fileno())
            digest = checksum.hexdigest()
            destination = self.path_for(digest)
            destination.parent.mkdir(parents=True, exist_ok=True)
            try:
                self._publish(staged_path, destination)
            except FileExistsError:
                self.verify(digest, length)
            return {"sha256": digest, "bytes": length, "path": destination}
        finally:
            staged_path.unlink(missing_ok=True)
