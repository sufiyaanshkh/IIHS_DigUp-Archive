"""Isolated SQLite storage for the IIHS Drive & SSD Archive Catalog.

The catalog database defaults to ``var/catalog.sqlite`` and can be relocated
with ``IIHS_CATALOG_DB``. It is completely separate from ``auth.sqlite`` and
from the read-only DigUp ``index.sqlite``.
"""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CATALOG_DB_PATH = PROJECT_ROOT / "var" / "catalog.sqlite"
_TRUE_VALUES = {"1", "true", "yes", "on"}
_FALSE_VALUES = {"0", "false", "no", "off", ""}

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS catalog_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    imported_by TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    drive_count INTEGER NOT NULL DEFAULT 0,
    folder_count INTEGER NOT NULL DEFAULT 0,
    ssd_count INTEGER NOT NULL DEFAULT 0,
    anomaly_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS drives (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sheet_name TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Media Lab',
    capacity_gb REAL,
    utilised_gb REAL,
    available_gb REAL,
    utilisation_pct REAL,
    health TEXT,
    format TEXT,
    moved_to_nas TEXT,
    nas_link TEXT,
    freefilesync_done TEXT,
    updated_by TEXT,
    updated_date TEXT,
    drive_footage TEXT,
    comments TEXT,
    anomalies_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drive_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drive_id INTEGER NOT NULL REFERENCES drives(id) ON DELETE CASCADE,
    folder_name TEXT NOT NULL,
    size_pre_gb REAL,
    size_post_gb REAL,
    effective_size_gb REAL,
    cleanup_status TEXT,
    nas_ingest_status TEXT,
    updated_by TEXT,
    notes TEXT,
    project_slug TEXT NOT NULL DEFAULT 'other',
    project_name TEXT NOT NULL DEFAULT 'Other',
    parsed_year INTEGER,
    parsed_month INTEGER,
    parsed_city TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ssd_allocations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT,
    item_name TEXT NOT NULL,
    size_label TEXT,
    assigned_to TEXT,
    status TEXT,
    backup_on_hdd TEXT,
    notes TEXT,
    available_storage TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_filters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    query TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'all',
    people_ids_json TEXT NOT NULL DEFAULT '[]',
    project_slug TEXT NOT NULL DEFAULT '',
    year TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS equipment_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sheet_name TEXT NOT NULL,
    location_group TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    item_name TEXT NOT NULL,
    usage_freq TEXT NOT NULL DEFAULT '',
    quantity TEXT NOT NULL DEFAULT '1',
    serial_number TEXT NOT NULL DEFAULT '',
    warranty_expiry TEXT NOT NULL DEFAULT '',
    dimensions TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    issue TEXT NOT NULL DEFAULT '',
    physical_location TEXT NOT NULL DEFAULT '',
    last_verified_date TEXT NOT NULL DEFAULT '',
    assigned_to TEXT NOT NULL DEFAULT '',
    verified_by TEXT NOT NULL DEFAULT '',
    doc_link TEXT NOT NULL DEFAULT '',
    po_number TEXT NOT NULL DEFAULT '',
    invoice_number TEXT NOT NULL DEFAULT '',
    comments TEXT NOT NULL DEFAULT '',
    is_dead_asset INTEGER NOT NULL DEFAULT 0,
    linked_drive_id INTEGER,
    linked_ssd_id INTEGER,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drive_folders_drive_id ON drive_folders(drive_id);
CREATE INDEX IF NOT EXISTS idx_drive_folders_project_slug ON drive_folders(project_slug);
CREATE INDEX IF NOT EXISTS idx_catalog_audit_created_at ON catalog_audit(created_at);
CREATE INDEX IF NOT EXISTS idx_saved_filters_user_created ON saved_filters(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_equipment_items_serial_number ON equipment_items(serial_number);
CREATE INDEX IF NOT EXISTS idx_equipment_items_location_group ON equipment_items(location_group);
CREATE INDEX IF NOT EXISTS idx_equipment_items_status ON equipment_items(status);
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def catalog_enabled() -> bool:
    raw = os.getenv("IIHS_CATALOG_ENABLED", "true").strip().lower()
    if raw in _FALSE_VALUES:
        return False
    if raw in _TRUE_VALUES:
        return True
    return True


def catalog_db_path(
    path: str | os.PathLike[str] | None = None,
    *,
    data_dir: str | os.PathLike[str] | None = None,
) -> Path:
    if path is not None:
        resolved = Path(path).expanduser()
        return resolved if resolved.is_absolute() else PROJECT_ROOT / resolved

    configured = os.getenv("IIHS_CATALOG_DB", "").strip()
    if configured:
        resolved = Path(configured).expanduser()
        return resolved if resolved.is_absolute() else PROJECT_ROOT / resolved

    if data_dir is not None:
        base = Path(data_dir).expanduser()
        base = base if base.is_absolute() else PROJECT_ROOT / base
        return base / "catalog.sqlite"

    return DEFAULT_CATALOG_DB_PATH


def connect(path: str | os.PathLike[str] | None = None) -> sqlite3.Connection:
    db_path = catalog_db_path(path)
    db_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        descriptor = os.open(db_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        pass
    else:
        os.close(descriptor)
    connection = sqlite3.connect(
        db_path,
        timeout=10.0,
        isolation_level=None,
        check_same_thread=False,
    )
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode = WAL")
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 10000")
    connection.execute("PRAGMA synchronous = NORMAL")
    return connection


def init_db(path: str | os.PathLike[str] | None = None) -> Path:
    db_path = catalog_db_path(path)
    connection = connect(db_path)
    try:
        connection.executescript(_SCHEMA_SQL)
        folder_cols = {
            row[1] for row in connection.execute("PRAGMA table_info(drive_folders)").fetchall()
        }
        if "parsed_month" not in folder_cols:
            connection.execute("ALTER TABLE drive_folders ADD COLUMN parsed_month INTEGER")
        connection.execute("PRAGMA foreign_keys = ON")
        return db_path
    finally:
        connection.close()


def record_audit(
    connection: sqlite3.Connection,
    *,
    actor_user_id: str,
    actor_email: str,
    action: str,
    target_type: str,
    target_id: str | int | None = None,
    details: dict[str, Any] | None = None,
) -> None:
    connection.execute(
        "INSERT INTO catalog_audit(actor_user_id, actor_email, action, target_type, target_id, details_json, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            actor_user_id,
            actor_email,
            action,
            target_type,
            str(target_id) if target_id is not None else None,
            json.dumps(details or {}, sort_keys=True),
            utc_now_iso(),
        ),
    )
