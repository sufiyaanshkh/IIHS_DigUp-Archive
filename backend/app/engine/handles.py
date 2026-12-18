from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import sqlite3
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.auth.database import connect

MAX_HANDLE_LIFETIME_SECONDS = 86400
HANDLE_KEY_PURPOSE = "media-handle-v1"

_IN_MEMORY_SCHEMA = """
CREATE TABLE IF NOT EXISTS media_handles (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    root_id TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    mtime_ns INTEGER NOT NULL,
    kind TEXT NOT NULL,
    segment_id INTEGER,
    loc REAL,
    loc_end REAL,
    code INTEGER NOT NULL DEFAULT 0 CHECK (code IN (0, 1)),
    archive INTEGER NOT NULL DEFAULT 0 CHECK (archive IN (0, 1)),
    index_generation INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_handles_session ON media_handles(session_id);
CREATE INDEX IF NOT EXISTS idx_media_handles_expires_at ON media_handles(expires_at);
"""


def root_identifier(root: Path) -> str:
    """Stable opaque identifier for a resolved root directory (never exposes absolute paths)."""
    return hashlib.sha256(str(root.resolve()).encode("utf-8")).hexdigest()[:32]


def derive_handle_key(session_secret: str, *, purpose: str = HANDLE_KEY_PURPOSE) -> bytes:
    """Derive a domain-separated HMAC key from the session secret."""
    return hmac.new(
        session_secret.encode("utf-8"),
        purpose.encode("utf-8"),
        hashlib.sha256,
    ).digest()


def stable_handle_id(
    session_secret: str,
    *,
    root_id: str,
    relative_path: str,
    file_size: int,
    mtime_ns: int,
    kind: str,
    segment_id: int | None,
    loc: float | None,
    loc_end: float | None,
    code: bool,
    archive: bool,
    purpose: str = HANDLE_KEY_PURPOSE,
) -> str:
    """Deterministic, opaque, session-bound handle ID (32 base64url chars of HMAC-SHA256)."""
    payload = "|".join((
        root_id,
        relative_path,
        str(file_size),
        str(mtime_ns),
        kind,
        "" if segment_id is None else str(segment_id),
        "" if loc is None else repr(float(loc)),
        "" if loc_end is None else repr(float(loc_end)),
        "1" if code else "0",
        "1" if archive else "0",
    ))
    key = derive_handle_key(session_secret, purpose=purpose)
    digest = hmac.new(key, payload.encode("utf-8"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii")[:32]


@dataclass
class StoredHandle:
    id: str
    session_id: str
    root_id: str
    relative_path: str
    file_size: int
    mtime_ns: int
    kind: str
    segment_id: int | None
    loc: float | None
    loc_end: float | None
    code: bool
    archive: bool
    index_generation: int
    created_at: float
    expires_at: float
    # Ephemeral in-memory display cache only; never persisted to SQLite.
    display_hit: dict[str, Any] | None = None


class MediaHandleStore:
    """Persistent SQLite-backed media handle store with a bounded in-process LRU cache."""

    def __init__(self, db_path: Path | str | None = None, *, lru_maxsize: int = 512):
        self.db_path = Path(db_path) if db_path is not None else None
        self.lru_maxsize = max(16, lru_maxsize)
        self._lock = threading.Lock()
        self._lru: OrderedDict[str, StoredHandle] = OrderedDict()
        self._mem_conn: sqlite3.Connection | None = None
        if self.db_path is None:
            conn = sqlite3.connect(":memory:", isolation_level=None, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.executescript(_IN_MEMORY_SCHEMA)
            self._mem_conn = conn

    def _open(self) -> tuple[sqlite3.Connection, bool]:
        if self._mem_conn is not None:
            return self._mem_conn, False
        assert self.db_path is not None
        return connect(self.db_path), True

    def _lru_put(self, record: StoredHandle) -> None:
        self._lru[record.id] = record
        self._lru.move_to_end(record.id)
        while len(self._lru) > self.lru_maxsize:
            self._lru.popitem(last=False)

    def register_batch(self, records: list[StoredHandle]) -> None:
        if not records:
            return
        rows = [
            (
                r.id,
                r.session_id,
                r.root_id,
                r.relative_path,
                r.file_size,
                r.mtime_ns,
                r.kind,
                r.segment_id,
                r.loc,
                r.loc_end,
                1 if r.code else 0,
                1 if r.archive else 0,
                r.index_generation,
                r.created_at,
                r.expires_at,
            )
            for r in records
        ]
        conn, should_close = self._open()
        try:
            with self._lock:
                conn.execute("BEGIN IMMEDIATE")
                try:
                    conn.executemany(
                        "INSERT INTO media_handles("
                        "id, session_id, root_id, relative_path, file_size, mtime_ns, "
                        "kind, segment_id, loc, loc_end, code, archive, index_generation, "
                        "created_at, expires_at"
                        ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                        "ON CONFLICT(id) DO UPDATE SET "
                        "index_generation = excluded.index_generation, "
                        "expires_at = MAX(media_handles.expires_at, excluded.expires_at)",
                        rows,
                    )
                    conn.commit()
                except Exception:
                    if conn.in_transaction:
                        conn.rollback()
                    raise
                for record in records:
                    existing = self._lru.get(record.id)
                    if existing is not None:
                        record.created_at = existing.created_at
                        record.expires_at = max(existing.expires_at, record.expires_at)
                    self._lru_put(record)
        finally:
            if should_close:
                conn.close()

    def _maybe_extend_expiry(self, record: StoredHandle, *, now: float, ttl_seconds: int | None) -> None:
        if ttl_seconds is None or ttl_seconds <= 0:
            return
        remaining = record.expires_at - now
        if remaining >= ttl_seconds / 2:
            return
        max_expires = record.created_at + MAX_HANDLE_LIFETIME_SECONDS
        new_expires = min(now + ttl_seconds, max_expires)
        if new_expires <= record.expires_at:
            return
        conn, should_close = self._open()
        try:
            conn.execute(
                "UPDATE media_handles SET expires_at = ? WHERE id = ?",
                (new_expires, record.id),
            )
        finally:
            if should_close:
                conn.close()
        record.expires_at = new_expires

    def get(self, handle: str, *, session_id: str, ttl_seconds: int | None = None) -> StoredHandle | None:
        now = time.time()
        with self._lock:
            cached = self._lru.get(handle)
            if cached is not None:
                if cached.expires_at <= now:
                    self._lru.pop(handle, None)
                    self._delete_handle_locked(handle)
                    return None
                if not secrets.compare_digest(cached.session_id, session_id):
                    return None
                self._maybe_extend_expiry(cached, now=now, ttl_seconds=ttl_seconds)
                self._lru.move_to_end(handle)
                return cached

        conn, should_close = self._open()
        try:
            row = conn.execute(
                "SELECT id, session_id, root_id, relative_path, file_size, mtime_ns, "
                "kind, segment_id, loc, loc_end, code, archive, index_generation, "
                "created_at, expires_at "
                "FROM media_handles WHERE id = ?",
                (handle,),
            ).fetchone()
        finally:
            if should_close:
                conn.close()

        if row is None:
            return None
        if float(row["expires_at"]) <= now:
            self.delete_handle(handle)
            return None
        if not secrets.compare_digest(str(row["session_id"]), session_id):
            return None

        record = StoredHandle(
            id=str(row["id"]),
            session_id=str(row["session_id"]),
            root_id=str(row["root_id"]),
            relative_path=str(row["relative_path"]),
            file_size=int(row["file_size"]),
            mtime_ns=int(row["mtime_ns"]),
            kind=str(row["kind"]),
            segment_id=int(row["segment_id"]) if row["segment_id"] is not None else None,
            loc=float(row["loc"]) if row["loc"] is not None else None,
            loc_end=float(row["loc_end"]) if row["loc_end"] is not None else None,
            code=bool(row["code"]),
            archive=bool(row["archive"]),
            index_generation=int(row["index_generation"]),
            created_at=float(row["created_at"]),
            expires_at=float(row["expires_at"]),
        )
        with self._lock:
            self._maybe_extend_expiry(record, now=now, ttl_seconds=ttl_seconds)
            self._lru_put(record)
        return record

    def _delete_handle_locked(self, handle: str) -> None:
        conn, should_close = self._open()
        try:
            conn.execute("DELETE FROM media_handles WHERE id = ?", (handle,))
        finally:
            if should_close:
                conn.close()

    def delete_handle(self, handle: str) -> None:
        with self._lock:
            self._lru.pop(handle, None)
            self._delete_handle_locked(handle)

    def delete_session(self, session_id: str) -> int:
        conn, should_close = self._open()
        try:
            with self._lock:
                for key in [k for k, v in self._lru.items() if v.session_id == session_id]:
                    self._lru.pop(key, None)
                cursor = conn.execute(
                    "DELETE FROM media_handles WHERE session_id = ?",
                    (session_id,),
                )
                return cursor.rowcount
        finally:
            if should_close:
                conn.close()

    def clear_lru(self) -> None:
        with self._lock:
            self._lru.clear()

    def purge_expired(self, *, now: float | None = None) -> int:
        cutoff = time.time() if now is None else now
        now_iso = datetime.fromtimestamp(cutoff, tz=timezone.utc).isoformat(timespec="seconds")
        conn, should_close = self._open()
        try:
            with self._lock:
                for key in [k for k, v in self._lru.items() if v.expires_at <= cutoff]:
                    self._lru.pop(key, None)
                has_sessions = (
                    conn.execute(
                        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'"
                    ).fetchone()
                    is not None
                )
                if has_sessions:
                    cursor = conn.execute(
                        "DELETE FROM media_handles "
                        "WHERE expires_at <= ? "
                        "OR session_id IN ("
                        "  SELECT id FROM sessions WHERE revoked_at IS NOT NULL OR expires_at <= ?"
                        ")",
                        (cutoff, now_iso),
                    )
                else:
                    cursor = conn.execute(
                        "DELETE FROM media_handles WHERE expires_at <= ?",
                        (cutoff,),
                    )
                return cursor.rowcount
        finally:
            if should_close:
                conn.close()

    def close(self) -> None:
        with self._lock:
            self._lru.clear()
            if self._mem_conn is not None:
                self._mem_conn.close()
                self._mem_conn = None
