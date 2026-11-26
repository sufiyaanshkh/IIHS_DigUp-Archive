from __future__ import annotations

import os
import sqlite3
import stat
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path

from app.faces.config import FacesConfig


SCHEMA_VERSION = 1


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _set_mode(path: Path, mode: int) -> None:
    if os.name == "posix":
        path.chmod(mode)
        actual = stat.S_IMODE(path.stat().st_mode)
        if actual != mode:
            raise PermissionError(f"Could not secure face database path: {path.name}")


def initialize(config: FacesConfig) -> Path:
    config.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    _set_mode(config.data_dir, 0o700)
    database_path = config.data_dir / "faces.sqlite"
    try:
        descriptor = os.open(database_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        if database_path.is_symlink() or not database_path.is_file():
            raise OSError("Face database path must be a regular file")
    else:
        os.close(descriptor)
    _set_mode(database_path, 0o600)

    with closing(sqlite3.connect(database_path, timeout=10, isolation_level=None)) as connection:
        connection.execute("PRAGMA journal_mode = WAL")
        connection.execute("PRAGMA synchronous = FULL")
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute(
            "CREATE TABLE IF NOT EXISTS face_migrations "
            "(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)"
        )
        connection.execute("BEGIN IMMEDIATE")
        try:
            current = connection.execute(
                "SELECT COALESCE(MAX(version), 0) FROM face_migrations"
            ).fetchone()[0]
            if current > SCHEMA_VERSION:
                raise RuntimeError("Face database was created by a newer application version")
            if current < 1:
                statement = ""
                for line in _SCHEMA_V1.splitlines(keepends=True):
                    statement += line
                    if sqlite3.complete_statement(statement):
                        if statement.strip():
                            connection.execute(statement)
                        statement = ""
                if statement.strip():
                    raise RuntimeError("Face database migration contains an incomplete statement")
                connection.execute(
                    "INSERT INTO face_migrations(version, applied_at) VALUES(?, ?)",
                    (1, _utc_now()),
                )
            connection.commit()
        except Exception:
            if connection.in_transaction:
                connection.rollback()
            raise
    _set_mode(database_path, 0o600)
    return database_path


@contextmanager
def connect(config: FacesConfig) -> Iterator[sqlite3.Connection]:
    path = config.data_dir / "faces.sqlite"
    if not path.is_file() or path.is_symlink():
        raise FileNotFoundError("Face database is not initialized")
    connection = sqlite3.connect(path, timeout=10, isolation_level=None)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 10000")
    try:
        yield connection
    finally:
        connection.close()


def status_counts(config: FacesConfig) -> dict[str, int]:
    with connect(config) as connection:
        return {
            "people": connection.execute("SELECT COUNT(*) FROM people").fetchone()[0],
            "enrollment_images": connection.execute("SELECT COUNT(*) FROM enrollment_images").fetchone()[0],
            "media_files": connection.execute("SELECT COUNT(*) FROM media_files").fetchone()[0],
            "detections": connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0],
            "pending_review": connection.execute(
                "SELECT COUNT(*) FROM detections WHERE status = 'review'"
            ).fetchone()[0],
        }


_SCHEMA_V1 = """
CREATE TABLE people (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    aliases TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL CHECK (status IN ('active', 'former', 'opted_out')),
    source_folder TEXT,
    consent_state TEXT NOT NULL DEFAULT 'unknown',
    consent_at TEXT,
    notice_version TEXT,
    opted_out_at TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX people_normalized_name ON people(normalized_name);

CREATE TABLE enrollment_images (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    relative_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    quality TEXT NOT NULL DEFAULT '{}',
    embedding BLOB,
    crop BLOB,
    model_id TEXT NOT NULL,
    accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted IN (0, 1)),
    reason TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX enrollment_images_person ON enrollment_images(person_id);

CREATE TABLE media_files (
    id TEXT PRIMARY KEY,
    root_id TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ns INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    pipeline_version TEXT NOT NULL,
    scanned_at TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    error TEXT,
    UNIQUE(root_id, relative_path, size, mtime_ns)
);

CREATE TABLE detections (
    id TEXT PRIMARY KEY,
    media_id TEXT NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    frame_ms INTEGER,
    bbox TEXT NOT NULL,
    det_score REAL NOT NULL,
    quality TEXT NOT NULL DEFAULT '{}',
    person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
    match_score REAL,
    runner_up_score REAL,
    status TEXT NOT NULL CHECK (status IN ('auto', 'review', 'confirmed', 'rejected')),
    reviewed_by TEXT,
    model_id TEXT NOT NULL,
    embedding BLOB,
    created_at TEXT NOT NULL
);
CREATE INDEX detections_person ON detections(person_id, status);
CREATE INDEX detections_media ON detections(media_id);

CREATE TABLE review (
    id TEXT PRIMARY KEY,
    detection_id TEXT NOT NULL UNIQUE REFERENCES detections(id) ON DELETE CASCADE,
    proposed_person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
    assigned_to TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE pipeline_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE face_audit (
    id INTEGER PRIMARY KEY,
    actor_user_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target_person_id TEXT,
    details TEXT NOT NULL DEFAULT '{}',
    request_id TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX face_audit_created_at ON face_audit(created_at);
"""
