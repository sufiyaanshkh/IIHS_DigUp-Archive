"""FastAPI routes for the isolated IIHS Drive & SSD Archive Catalog."""

from __future__ import annotations

import calendar
import csv
import io
import json
import os
import re
import sqlite3
from contextlib import closing
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.auth.action_audit import audit_action
from app.auth.authorization import (
    AuthenticatedSession,
    current_session,
    require_csrf,
    require_roles,
)
from app.auth.database import get_db
from app.auth.local import check_rate_limit
from app.catalog.classifier import classify_folder
from app.catalog.db import (
    catalog_db_path,
    catalog_enabled,
    connect,
    init_db,
    record_audit,
    utc_now_iso,
)
from app.catalog.equipment_import import (
    import_equipment_bytes,
    normalize_equipment_date,
    normalize_equipment_status,
)
from app.catalog.excel_import import (
    MAX_COMPRESSED_BYTES,
    CatalogImportError,
    detect_drive_anomalies,
    import_workbook_bytes,
    normalize_health,
)

router = APIRouter(prefix="/api/catalog", tags=["catalog"])

_WRITE_ROLES = ("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR")
_MAX_MULTIPART_BYTES = MAX_COMPRESSED_BYTES + 1024 * 1024  # 25 MiB file + 1 MiB multipart framing
_BOUNDARY_RE = re.compile(r'boundary=(?:"([^"]+)"|([^;\s]+))', re.IGNORECASE)
_DISP_NAME_RE = re.compile(r'\bname="([^"]+)"', re.IGNORECASE)
_DISP_FILENAME_RE = re.compile(r'\bfilename="([^"]*)"', re.IGNORECASE)
_DISP_FILENAME_STAR_RE = re.compile(r"\bfilename\*=UTF-8''([^;\r\n]+)", re.IGNORECASE)
_CSV_DANGEROUS_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_MAX_SAVED_FILTERS_PER_USER = 50
_SLUG_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")
_DUP_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")
_COPY_PREFIX_RE = re.compile(r"^(?:copy|backup)\s+of\s+(.+)$", re.IGNORECASE)
_COPY_NUM_CODE_RE = re.compile(r"^(?:\d+\s+)?([a-z]{1,4}\d+)\s+(?:copy|backup)\b", re.IGNORECASE)
_COPY_SUFFIX_RE = re.compile(r"^(.+?)\s+(?:copy|backup)$", re.IGNORECASE)
_DRIVE_CODE_TOKEN_RE = re.compile(r"\b([a-z]{1,4}\d+)\b", re.IGNORECASE)


class DrivePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: str | None = Field(default=None, max_length=200)
    category: str | None = Field(default=None, max_length=64)
    health: str | None = Field(default=None, max_length=64)
    format: str | None = Field(default=None, max_length=64)
    moved_to_nas: str | None = Field(default=None, max_length=64)
    nas_link: str | None = Field(default=None, max_length=500)
    freefilesync_done: str | None = Field(default=None, max_length=64)
    updated_by: str | None = Field(default=None, max_length=120)
    updated_date: str | None = Field(default=None, max_length=64)
    drive_footage: str | None = Field(default=None, max_length=2000)
    comments: str | None = Field(default=None, max_length=2000)


class FolderPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cleanup_status: str | None = Field(default=None, max_length=120)
    nas_ingest_status: str | None = Field(default=None, max_length=120)
    updated_by: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)
    project_name: str | None = Field(default=None, max_length=120)
    project_slug: str | None = Field(default=None, max_length=120)
    parsed_year: int | None = Field(default=None, ge=1990, le=2100)
    parsed_city: str | None = Field(default=None, max_length=120)


class SsdPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_id: str | None = Field(default=None, max_length=120)
    item_name: str | None = Field(default=None, max_length=200)
    size_label: str | None = Field(default=None, max_length=64)
    assigned_to: str | None = Field(default=None, max_length=120)
    status: str | None = Field(default=None, max_length=64)
    backup_on_hdd: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)
    available_storage: str | None = Field(default=None, max_length=120)


class SavedFilterCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=80)
    query: str = Field(default="", max_length=200)
    kind: str = Field(default="all", max_length=32)
    people_ids: list[str] = Field(default_factory=list, max_length=25)
    project_slug: str = Field(default="", max_length=80)
    year: str = Field(default="", max_length=10)
    city: str = Field(default="", max_length=80)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Preset name must not be blank")
        return cleaned

    @field_validator("people_ids")
    @classmethod
    def _validate_people_ids(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        for item in value:
            text = str(item).strip()
            if text:
                cleaned.append(text[:120])
        return cleaned


class EquipmentPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: str | None = Field(default=None, max_length=64)
    assigned_to: str | None = Field(default=None, max_length=120)
    physical_location: str | None = Field(default=None, max_length=200)
    issue: str | None = Field(default=None, max_length=500)
    comments: str | None = Field(default=None, max_length=2000)
    verified_by: str | None = Field(default=None, max_length=120)
    last_verified_date: str | None = Field(default=None, max_length=64)


class EquipmentVerifyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    verified_by: str | None = Field(default=None, max_length=120)


def _require_enabled() -> None:
    if not catalog_enabled():
        raise HTTPException(status_code=404, detail="Archive catalog is disabled")


def _resolve_db_path(request: Request) -> Path:
    env_path = os.getenv("IIHS_CATALOG_DB", "").strip()
    if env_path:
        return catalog_db_path(env_path)
    app_catalog_db = getattr(request.app.state, "catalog_db_path", None)
    if app_catalog_db:
        return catalog_db_path(app_catalog_db)
    auth_db_path = getattr(request.app.state, "db_path", None)
    if auth_db_path:
        return Path(auth_db_path).with_name("catalog.sqlite")
    return catalog_db_path()


def _enforce_write_rate_limit(
    auth_db: sqlite3.Connection,
    session: AuthenticatedSession,
    *,
    category: str,
    limit: int,
) -> None:
    if not check_rate_limit(auth_db, category, session.user_id, limit=limit, window_seconds=900):
        raise HTTPException(
            status_code=429,
            detail="Too many catalog write requests. Please try again later.",
        )


def _try_auth_audit(request: Request, session: AuthenticatedSession, action: str) -> None:
    if getattr(request.state, "auth_db", None) is not None:
        audit_action(request, session, action)


def _parse_anomalies(raw: str | None) -> list[dict[str, str]]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except (ValueError, TypeError):
        return []


def _serialize_drive(row: sqlite3.Row, *, folder_count: int | None = None) -> dict[str, Any]:
    anomalies = [
        {
            "drive_id": row["id"],
            "sheet_name": row["sheet_name"],
            "severity": item.get("severity", "warning"),
            "code": item.get("code", "anomaly"),
            "message": item.get("message", ""),
        }
        for item in _parse_anomalies(row["anomalies_json"])
    ]
    result: dict[str, Any] = {
        "id": row["id"],
        "sheet_name": row["sheet_name"],
        "display_name": row["display_name"],
        "category": row["category"],
        "capacity_gb": row["capacity_gb"],
        "utilised_gb": row["utilised_gb"],
        "available_gb": row["available_gb"],
        "utilisation_pct": row["utilisation_pct"],
        "health": row["health"],
        "format": row["format"],
        "moved_to_nas": row["moved_to_nas"],
        "nas_link": row["nas_link"],
        "freefilesync_done": row["freefilesync_done"],
        "updated_by": row["updated_by"],
        "updated_date": row["updated_date"],
        "drive_footage": row["drive_footage"],
        "comments": row["comments"],
        "anomalies": anomalies,
        "updated_at": row["updated_at"],
    }
    if folder_count is not None:
        result["folder_count"] = folder_count
    return result


def _serialize_folder(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "drive_id": row["drive_id"],
        "folder_name": row["folder_name"],
        "size_pre_gb": row["size_pre_gb"],
        "size_post_gb": row["size_post_gb"],
        "effective_size_gb": row["effective_size_gb"],
        "cleanup_status": row["cleanup_status"],
        "nas_ingest_status": row["nas_ingest_status"],
        "updated_by": row["updated_by"],
        "notes": row["notes"],
        "project_slug": row["project_slug"],
        "project_name": row["project_name"],
        "parsed_year": row["parsed_year"],
        "parsed_city": row["parsed_city"],
        "updated_at": row["updated_at"],
    }


def _serialize_ssd(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "item_id": row["item_id"],
        "item_name": row["item_name"],
        "size_label": row["size_label"],
        "assigned_to": row["assigned_to"],
        "status": row["status"],
        "backup_on_hdd": row["backup_on_hdd"],
        "notes": row["notes"],
        "available_storage": row["available_storage"],
        "updated_at": row["updated_at"],
    }


def _serialize_import(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {
        "id": row["id"],
        "filename": row["filename"],
        "imported_by": row["imported_by"],
        "imported_at": row["imported_at"],
        "drive_count": row["drive_count"],
        "folder_count": row["folder_count"],
        "ssd_count": row["ssd_count"],
        "anomaly_count": row["anomaly_count"],
    }


def _is_nas_migrated(value: str | None) -> bool:
    if not value:
        return False
    lower = value.strip().lower()
    return lower in ("yes", "y", "true", "done", "1", "migrated", "completed") or lower.startswith("yes")


def _is_folder_nas_ingested(value: str | None) -> bool:
    if not value:
        return False
    lower = value.strip().lower()
    if lower in ("no", "n", "false", "0", "pending", "queued", "not started", "in progress", "blocked", "partial"):
        return False
    return (
        lower in ("yes", "y", "true", "done", "1", "ingested", "complete", "completed", "migrated", "uploaded", "synced")
        or lower.startswith(("yes", "done", "ingest", "complet", "migrat"))
    )


def _is_folder_cleanup_complete(value: str | None) -> bool:
    if not value:
        return False
    lower = value.strip().lower()
    if lower in ("no", "n", "false", "0", "pending", "not started", "in progress", "blocked", "partial", "todo", "to do"):
        return False
    return (
        lower in ("yes", "y", "true", "done", "1", "clean", "cleaned", "complete", "completed", "verified")
        or lower.startswith(("yes", "done", "clean", "complet", "verif"))
    )


def _parse_str_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(item) for item in parsed if str(item).strip()]
    except (ValueError, TypeError):
        pass
    return []


def _serialize_saved_filter(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "name": row["name"],
        "query": row["query"],
        "kind": row["kind"],
        "people_ids": _parse_str_list(row["people_ids_json"]),
        "project_slug": row["project_slug"],
        "year": row["year"],
        "city": row["city"],
        "created_at": row["created_at"],
    }


def _aggregate_project_rollup(rows: list[sqlite3.Row]) -> dict[str, Any]:
    slug = rows[0]["project_slug"]
    name = rows[0]["project_name"] or slug
    drive_ids: set[int] = set()
    years: set[str] = set()
    cities: set[str] = set()
    drive_names: set[str] = set()
    total_gb = 0.0
    nas_ingested_folders = 0
    cleanup_complete_folders = 0

    for row in rows:
        drive_ids.add(int(row["drive_id"]))
        total_gb += float(row["effective_size_gb"] or 0.0)
        if _is_folder_nas_ingested(row["nas_ingest_status"]):
            nas_ingested_folders += 1
        if _is_folder_cleanup_complete(row["cleanup_status"]):
            cleanup_complete_folders += 1
        if row["parsed_year"] is not None:
            years.add(str(row["parsed_year"]))
        city = (row["parsed_city"] or "").strip()
        if city:
            cities.add(city)
        dname = (row["drive_display_name"] or row["drive_sheet_name"] or "").strip()
        if dname:
            drive_names.add(dname)

    return {
        "slug": slug,
        "name": name,
        "drive_count": len(drive_ids),
        "folder_count": len(rows),
        "total_gb": round(total_gb, 2),
        "nas_ingested_folders": nas_ingested_folders,
        "cleanup_complete_folders": cleanup_complete_folders,
        "years": sorted(years),
        "cities": sorted(cities),
        "drive_names": sorted(drive_names),
    }


def _health_bucket(value: str | None) -> str:
    norm = normalize_health(value)
    if norm in ("Good", "OK", "Critical", "Dead"):
        return norm
    return "Unknown"


def _csv_safe_cell(value: Any) -> str:
    if value is None:
        return ""
    text = str(value)
    if text and text[0] in _CSV_DANGEROUS_PREFIXES:
        return "'" + text
    return text


async def _read_bounded_body(request: Request, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail="Workbook exceeds the 25 MiB compressed upload limit",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _extract_multipart_file(content_type: str, body: bytes) -> tuple[str, bytes]:
    match = _BOUNDARY_RE.search(content_type)
    if not match:
        raise HTTPException(status_code=422, detail="Missing multipart boundary")
    boundary = (match.group(1) or match.group(2)).encode("latin-1")
    delimiter = b"--" + boundary
    parts = body.split(delimiter)
    for part in parts[1:]:
        if part.startswith(b"--"):
            break
        if part.startswith(b"\r\n"):
            part = part[2:]
        elif part.startswith(b"\n"):
            part = part[1:]
        sep_idx = part.find(b"\r\n\r\n")
        sep_len = 4
        if sep_idx == -1:
            sep_idx = part.find(b"\n\n")
            sep_len = 2
        if sep_idx == -1:
            continue
        header_block = part[:sep_idx].decode("utf-8", errors="replace")
        payload = part[sep_idx + sep_len :]
        if payload.endswith(b"\r\n"):
            payload = payload[:-2]
        elif payload.endswith(b"\n"):
            payload = payload[:-1]

        name_match = _DISP_NAME_RE.search(header_block)
        if not name_match or name_match.group(1) != "file":
            continue

        star_match = _DISP_FILENAME_STAR_RE.search(header_block)
        if star_match:
            filename = unquote(star_match.group(1).strip())
        else:
            fn_match = _DISP_FILENAME_RE.search(header_block)
            filename = fn_match.group(1) if fn_match else ""
        return filename, payload

    raise HTTPException(status_code=422, detail="Multipart form-data must include a 'file' field")


@router.get("/status")
def catalog_status(
    request: Request,
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    if not catalog_enabled():
        return {
            "enabled": False,
            "drive_count": 0,
            "folder_count": 0,
            "ssd_count": 0,
            "anomaly_count": 0,
            "last_import_at": None,
            "last_import_filename": None,
        }
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        drive_count = int(conn.execute("SELECT COUNT(*) FROM drives").fetchone()[0])
        folder_count = int(conn.execute("SELECT COUNT(*) FROM drive_folders").fetchone()[0])
        ssd_count = int(conn.execute("SELECT COUNT(*) FROM ssd_allocations").fetchone()[0])
        anomaly_count = sum(
            len(_parse_anomalies(row["anomalies_json"]))
            for row in conn.execute("SELECT anomalies_json FROM drives").fetchall()
        )
        last_imp = conn.execute(
            "SELECT filename, imported_at FROM catalog_imports ORDER BY id DESC LIMIT 1"
        ).fetchone()
    return {
        "enabled": True,
        "drive_count": drive_count,
        "folder_count": folder_count,
        "ssd_count": ssd_count,
        "anomaly_count": anomaly_count,
        "last_import_at": last_imp["imported_at"] if last_imp else None,
        "last_import_filename": last_imp["filename"] if last_imp else None,
    }


@router.get("/overview")
def catalog_overview(
    request: Request,
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        drive_rows = conn.execute("SELECT * FROM drives ORDER BY id ASC").fetchall()
        folder_counts = {
            int(row["drive_id"]): int(row["cnt"])
            for row in conn.execute(
                "SELECT drive_id, COUNT(*) AS cnt FROM drive_folders GROUP BY drive_id"
            ).fetchall()
        }
        folder_count = int(conn.execute("SELECT COUNT(*) FROM drive_folders").fetchone()[0])
        ssd_count = int(conn.execute("SELECT COUNT(*) FROM ssd_allocations").fetchone()[0])
        last_imp = conn.execute("SELECT * FROM catalog_imports ORDER BY id DESC LIMIT 1").fetchone()
        project_rows = conn.execute(
            """
            SELECT
                project_slug AS slug,
                project_name AS name,
                COUNT(DISTINCT drive_id) AS drive_count,
                COUNT(*) AS folder_count,
                COALESCE(SUM(COALESCE(effective_size_gb, 0.0)), 0.0) AS total_gb
            FROM drive_folders
            GROUP BY project_slug, project_name
            ORDER BY total_gb DESC, folder_count DESC, name ASC
            """
        ).fetchall()
        drive_equip_rows = conn.execute(
            """
            SELECT linked_drive_id, physical_location, location_group, serial_number
            FROM equipment_items
            WHERE linked_drive_id IS NOT NULL
            ORDER BY id ASC
            """
        ).fetchall()

    drive_equip_map: dict[int, tuple[str, str]] = {}
    for erow in drive_equip_rows:
        did = int(erow["linked_drive_id"])
        if did not in drive_equip_map:
            loc = (erow["physical_location"] or "").strip() or (erow["location_group"] or "").strip()
            ser = (erow["serial_number"] or "").strip()
            drive_equip_map[did] = (loc, ser)

    total_cap_gb = 0.0
    total_used_gb = 0.0
    total_avail_gb = 0.0
    media_cap_gb = 0.0
    media_used_gb = 0.0
    campus_cap_gb = 0.0
    campus_used_gb = 0.0
    health_counts = {"Good": 0, "OK": 0, "Critical": 0, "Dead": 0, "Unknown": 0}
    nas_migrated_count = 0

    drives_payload: list[dict[str, Any]] = []
    anomalies_payload: list[dict[str, Any]] = []

    for row in drive_rows:
        cap = float(row["capacity_gb"] or 0.0)
        used = float(row["utilised_gb"] or 0.0)
        avail = float(row["available_gb"] or 0.0)
        total_cap_gb += cap
        total_used_gb += used
        total_avail_gb += avail
        if (row["category"] or "").strip().lower() == "campus":
            campus_cap_gb += cap
            campus_used_gb += used
        else:
            media_cap_gb += cap
            media_used_gb += used

        health_counts[_health_bucket(row["health"])] += 1
        if _is_nas_migrated(row["moved_to_nas"]):
            nas_migrated_count += 1

        serialized = _serialize_drive(row, folder_count=folder_counts.get(int(row["id"]), 0))
        equip_info = drive_equip_map.get(int(row["id"]))
        if equip_info is not None:
            serialized["equipment_location"] = equip_info[0]
            serialized["equipment_serial"] = equip_info[1]
        drives_payload.append(serialized)
        for anomaly in serialized["anomalies"]:
            anomalies_payload.append(
                {
                    "drive_id": row["id"],
                    "sheet_name": row["sheet_name"],
                    "severity": anomaly.get("severity", "warning"),
                    "code": anomaly.get("code", "anomaly"),
                    "message": anomaly.get("message", ""),
                }
            )

    utilisation_pct = round((total_used_gb / total_cap_gb) * 100.0, 2) if total_cap_gb > 0 else 0.0
    projects_payload = [
        {
            "slug": row["slug"],
            "name": row["name"],
            "drive_count": int(row["drive_count"]),
            "folder_count": int(row["folder_count"]),
            "total_gb": round(float(row["total_gb"]), 2),
        }
        for row in project_rows
    ]

    return {
        "enabled": True,
        "summary": {
            "total_capacity_tb": round(total_cap_gb / 1000.0, 2),
            "total_utilised_tb": round(total_used_gb / 1000.0, 2),
            "total_available_tb": round(total_avail_gb / 1000.0, 2),
            "utilisation_pct": utilisation_pct,
            "media_lab_capacity_tb": round(media_cap_gb / 1000.0, 2),
            "media_lab_utilised_tb": round(media_used_gb / 1000.0, 2),
            "campus_capacity_tb": round(campus_cap_gb / 1000.0, 2),
            "campus_utilised_tb": round(campus_used_gb / 1000.0, 2),
            "drive_count": len(drive_rows),
            "folder_count": folder_count,
            "ssd_count": ssd_count,
            "health_counts": health_counts,
            "nas_migrated_count": nas_migrated_count,
        },
        "drives": drives_payload,
        "anomalies": anomalies_payload,
        "projects": projects_payload,
        "last_import": _serialize_import(last_imp),
    }


@router.get("/drives/{drive_id}")
def get_drive_detail(
    drive_id: int,
    request: Request,
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        row = conn.execute("SELECT * FROM drives WHERE id = ?", (drive_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Drive not found")
        folder_rows = conn.execute(
            "SELECT * FROM drive_folders WHERE drive_id = ? ORDER BY id ASC",
            (drive_id,),
        ).fetchall()

    drive = _serialize_drive(row, folder_count=len(folder_rows))
    anomalies = [
        {
            "drive_id": row["id"],
            "sheet_name": row["sheet_name"],
            "severity": item.get("severity", "warning"),
            "code": item.get("code", "anomaly"),
            "message": item.get("message", ""),
        }
        for item in drive["anomalies"]
    ]
    return {
        "drive": drive,
        "folders": [_serialize_folder(f) for f in folder_rows],
        "anomalies": anomalies,
    }


@router.post("/import")
async def import_catalog_workbook(
    request: Request,
    session: AuthenticatedSession = Depends(require_roles(*_WRITE_ROLES)),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_import", limit=15)

    content_type = request.headers.get("content-type", "")
    body = await _read_bounded_body(request, _MAX_MULTIPART_BYTES)
    if "multipart/form-data" in content_type.lower():
        filename, payload = _extract_multipart_file(content_type, body)
    else:
        filename = request.query_params.get("filename") or request.headers.get("x-filename", "")
        payload = body

    db_path = _resolve_db_path(request)
    try:
        import_record, anomalies_count = import_workbook_bytes(
            db_path=db_path,
            filename=filename,
            payload=payload,
            actor_user_id=session.user_id,
            actor_email=session.email,
        )
    except CatalogImportError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    _try_auth_audit(request, session, "catalog.import")
    return {"import": import_record, "anomalies_count": anomalies_count}


@router.patch("/drives/{drive_id}")
def update_drive(
    drive_id: int,
    body: DrivePatch,
    request: Request,
    session: AuthenticatedSession = Depends(require_roles(*_WRITE_ROLES)),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_write", limit=60)

    updates = body.model_dump(exclude_unset=True)
    if "health" in updates and updates["health"] is not None:
        updates["health"] = normalize_health(updates["health"])

    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT * FROM drives WHERE id = ?", (drive_id,)).fetchone()
            if row is None:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Drive not found")

            # Preserve existing formula_error anomalies while recomputing health/space anomalies
            existing_anomalies = _parse_anomalies(row["anomalies_json"])
            preserved_formula = [a for a in existing_anomalies if a.get("code") == "formula_error"]
            new_health = updates.get("health", row["health"])
            recomputed = detect_drive_anomalies(
                capacity_gb=row["capacity_gb"],
                utilised_gb=row["utilised_gb"],
                available_gb=row["available_gb"],
                utilisation_pct=row["utilisation_pct"],
                health=new_health,
                formula_errors=None,
            )
            combined_anomalies = preserved_formula + recomputed
            now = utc_now_iso()

            set_clauses = [f"{col} = ?" for col in updates.keys()]
            params: list[Any] = list(updates.values())
            set_clauses.extend(["anomalies_json = ?", "updated_at = ?"])
            params.extend([json.dumps(combined_anomalies), now, drive_id])

            conn.execute(f"UPDATE drives SET {', '.join(set_clauses)} WHERE id = ?", params)
            record_audit(
                conn,
                actor_user_id=session.user_id,
                actor_email=session.email,
                action="catalog.drive.updated",
                target_type="drive",
                target_id=drive_id,
                details={"fields": sorted(updates.keys())},
            )
            updated = conn.execute("SELECT * FROM drives WHERE id = ?", (drive_id,)).fetchone()
            folder_cnt = int(
                conn.execute("SELECT COUNT(*) FROM drive_folders WHERE drive_id = ?", (drive_id,)).fetchone()[0]
            )
            conn.commit()
        except HTTPException:
            raise
        except sqlite3.Error as exc:
            if conn.in_transaction:
                conn.rollback()
            raise HTTPException(status_code=500, detail="Failed to update drive") from exc

    _try_auth_audit(request, session, "catalog.drive.updated")
    return {"drive": _serialize_drive(updated, folder_count=folder_cnt)}


@router.patch("/folders/{folder_id}")
def update_folder(
    folder_id: int,
    body: FolderPatch,
    request: Request,
    session: AuthenticatedSession = Depends(require_roles(*_WRITE_ROLES)),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_write", limit=60)

    updates = body.model_dump(exclude_unset=True)
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT * FROM drive_folders WHERE id = ?", (folder_id,)).fetchone()
            if row is None:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Folder not found")

            now = utc_now_iso()
            set_clauses = [f"{col} = ?" for col in updates.keys()]
            params: list[Any] = list(updates.values())
            set_clauses.append("updated_at = ?")
            params.extend([now, folder_id])

            conn.execute(f"UPDATE drive_folders SET {', '.join(set_clauses)} WHERE id = ?", params)
            record_audit(
                conn,
                actor_user_id=session.user_id,
                actor_email=session.email,
                action="catalog.folder.updated",
                target_type="folder",
                target_id=folder_id,
                details={"fields": sorted(updates.keys())},
            )
            updated = conn.execute("SELECT * FROM drive_folders WHERE id = ?", (folder_id,)).fetchone()
            conn.commit()
        except HTTPException:
            raise
        except sqlite3.Error as exc:
            if conn.in_transaction:
                conn.rollback()
            raise HTTPException(status_code=500, detail="Failed to update folder") from exc

    _try_auth_audit(request, session, "catalog.folder.updated")
    return {"folder": _serialize_folder(updated)}


@router.get("/ssds")
def list_ssds(
    request: Request,
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = conn.execute("SELECT * FROM ssd_allocations ORDER BY id ASC").fetchall()
        ssd_equip_rows = conn.execute(
            """
            SELECT linked_ssd_id, physical_location, location_group, serial_number
            FROM equipment_items
            WHERE linked_ssd_id IS NOT NULL
            ORDER BY id ASC
            """
        ).fetchall()

    ssd_equip_map: dict[int, tuple[str, str]] = {}
    for erow in ssd_equip_rows:
        sid = int(erow["linked_ssd_id"])
        if sid not in ssd_equip_map:
            loc = (erow["physical_location"] or "").strip() or (erow["location_group"] or "").strip()
            ser = (erow["serial_number"] or "").strip()
            ssd_equip_map[sid] = (loc, ser)

    ssds_payload: list[dict[str, Any]] = []
    for row in rows:
        item = _serialize_ssd(row)
        equip_info = ssd_equip_map.get(int(row["id"]))
        if equip_info is not None:
            item["equipment_location"] = equip_info[0]
            item["equipment_serial"] = equip_info[1]
        ssds_payload.append(item)
    return {"ssds": ssds_payload}


@router.patch("/ssds/{ssd_id}")
def update_ssd(
    ssd_id: int,
    body: SsdPatch,
    request: Request,
    session: AuthenticatedSession = Depends(require_roles(*_WRITE_ROLES)),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_write", limit=60)

    updates = body.model_dump(exclude_unset=True)
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT * FROM ssd_allocations WHERE id = ?", (ssd_id,)).fetchone()
            if row is None:
                conn.rollback()
                raise HTTPException(status_code=404, detail="SSD allocation not found")

            now = utc_now_iso()
            set_clauses = [f"{col} = ?" for col in updates.keys()]
            params: list[Any] = list(updates.values())
            set_clauses.append("updated_at = ?")
            params.extend([now, ssd_id])

            conn.execute(f"UPDATE ssd_allocations SET {', '.join(set_clauses)} WHERE id = ?", params)
            record_audit(
                conn,
                actor_user_id=session.user_id,
                actor_email=session.email,
                action="catalog.ssd.updated",
                target_type="ssd",
                target_id=ssd_id,
                details={"fields": sorted(updates.keys())},
            )
            updated = conn.execute("SELECT * FROM ssd_allocations WHERE id = ?", (ssd_id,)).fetchone()
            conn.commit()
        except HTTPException:
            raise
        except sqlite3.Error as exc:
            if conn.in_transaction:
                conn.rollback()
            raise HTTPException(status_code=500, detail="Failed to update SSD allocation") from exc

    _try_auth_audit(request, session, "catalog.ssd.updated")
    return {"ssd": _serialize_ssd(updated)}


@router.get("/export.csv")
def export_catalog_csv(
    request: Request,
    _session: AuthenticatedSession = Depends(current_session),
) -> Response:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = conn.execute("SELECT * FROM drives ORDER BY id ASC").fetchall()

    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "sheet_name",
            "display_name",
            "category",
            "capacity_gb",
            "utilised_gb",
            "available_gb",
            "utilisation_pct",
            "health",
            "format",
            "moved_to_nas",
            "freefilesync_done",
            "updated_by",
            "updated_date",
            "drive_footage",
            "comments",
        ]
    )
    for row in rows:
        writer.writerow(
            [
                _csv_safe_cell(row["sheet_name"]),
                _csv_safe_cell(row["display_name"]),
                _csv_safe_cell(row["category"]),
                _csv_safe_cell(row["capacity_gb"]),
                _csv_safe_cell(row["utilised_gb"]),
                _csv_safe_cell(row["available_gb"]),
                _csv_safe_cell(row["utilisation_pct"]),
                _csv_safe_cell(row["health"]),
                _csv_safe_cell(row["format"]),
                _csv_safe_cell(row["moved_to_nas"]),
                _csv_safe_cell(row["freefilesync_done"]),
                _csv_safe_cell(row["updated_by"]),
                _csv_safe_cell(row["updated_date"]),
                _csv_safe_cell(row["drive_footage"]),
                _csv_safe_cell(row["comments"]),
            ]
        )

    return Response(
        content=buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="iihs-drive-catalog.csv"',
            "Cache-Control": "private, no-store",
        },
    )


@router.get("/projects")
def list_catalog_projects(
    request: Request,
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = conn.execute(
            """
            SELECT
                f.*,
                d.sheet_name AS drive_sheet_name,
                d.display_name AS drive_display_name
            FROM drive_folders f
            JOIN drives d ON d.id = f.drive_id
            ORDER BY f.id ASC
            """
        ).fetchall()

    grouped: dict[str, list[sqlite3.Row]] = {}
    for row in rows:
        grouped.setdefault(row["project_slug"], []).append(row)

    projects = [_aggregate_project_rollup(group_rows) for group_rows in grouped.values()]
    projects.sort(key=lambda item: (-item["total_gb"], item["name"].lower(), item["slug"]))
    return {"projects": projects}


@router.get("/projects/{slug}")
def get_catalog_project_detail(
    slug: str,
    request: Request,
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        folder_rows = conn.execute(
            """
            SELECT
                f.*,
                d.sheet_name AS drive_sheet_name,
                d.display_name AS drive_display_name,
                d.health AS drive_health,
                d.moved_to_nas AS moved_to_nas
            FROM drive_folders f
            JOIN drives d ON d.id = f.drive_id
            WHERE f.project_slug = ?
            ORDER BY COALESCE(f.effective_size_gb, 0.0) DESC, f.folder_name ASC, f.id ASC
            """,
            (slug,),
        ).fetchall()
        if not folder_rows:
            raise HTTPException(status_code=404, detail="Project not found")

        drive_folder_counts: dict[int, int] = {}
        for row in folder_rows:
            did = int(row["drive_id"])
            drive_folder_counts[did] = drive_folder_counts.get(did, 0) + 1

        drive_ids = sorted(drive_folder_counts.keys())
        placeholders = ",".join("?" for _ in drive_ids)
        drive_rows = conn.execute(
            f"SELECT * FROM drives WHERE id IN ({placeholders}) ORDER BY id ASC",
            drive_ids,
        ).fetchall()

    project = _aggregate_project_rollup(folder_rows)
    drives = [
        _serialize_drive(drow, folder_count=drive_folder_counts.get(int(drow["id"]), 0))
        for drow in drive_rows
    ]
    folders = [
        {
            **_serialize_folder(frow),
            "drive_sheet_name": frow["drive_sheet_name"] or "",
            "drive_display_name": frow["drive_display_name"] or "",
            "drive_health": frow["drive_health"] or "",
            "moved_to_nas": frow["moved_to_nas"] or "",
        }
        for frow in folder_rows
    ]
    return {
        "project": project,
        "drives": drives,
        "folders": folders,
    }


@router.get("/offline-search")
def offline_drive_search(
    request: Request,
    q: str = "",
    project: str = "",
    city: str = "",
    year: str = "",
    limit: int = Query(12, ge=1, le=50),
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = conn.execute(
            """
            SELECT
                f.id AS folder_id,
                f.drive_id,
                d.sheet_name,
                d.display_name AS drive_display_name,
                d.health AS drive_health,
                d.moved_to_nas,
                d.drive_footage,
                d.comments,
                f.folder_name,
                f.effective_size_gb,
                f.cleanup_status,
                f.nas_ingest_status,
                f.project_slug,
                f.project_name,
                f.parsed_year,
                f.parsed_city,
                f.updated_by,
                f.notes
            FROM drive_folders f
            JOIN drives d ON d.id = f.drive_id
            ORDER BY COALESCE(f.effective_size_gb, 0.0) DESC, f.folder_name ASC, f.id ASC
            """
        ).fetchall()

    tokens = [tok.lower() for tok in q.strip().split() if tok.strip()]
    project_filter = project.strip().lower()
    city_filter = city.strip().lower()
    year_filter = year.strip()

    matched: list[dict[str, Any]] = []
    for row in rows:
        if project_filter:
            slug_val = (row["project_slug"] or "").strip().lower()
            name_val = (row["project_name"] or "").strip().lower()
            if project_filter not in (slug_val, name_val):
                continue
        if city_filter:
            city_val = (row["parsed_city"] or "").strip().lower()
            if city_val != city_filter:
                continue
        if year_filter:
            year_val = str(row["parsed_year"]) if row["parsed_year"] is not None else ""
            if year_val != year_filter:
                continue

        if tokens:
            haystacks = (
                (row["folder_name"] or "").lower(),
                (row["project_name"] or "").lower(),
                (row["parsed_city"] or "").lower(),
                (row["drive_footage"] or "").lower(),
                (row["comments"] or "").lower(),
                (row["sheet_name"] or "").lower(),
                (row["notes"] or "").lower(),
            )
            if not all(any(tok in field for field in haystacks) for tok in tokens):
                continue

        matched.append(
            {
                "folder_id": int(row["folder_id"]),
                "drive_id": int(row["drive_id"]),
                "sheet_name": row["sheet_name"] or "",
                "drive_display_name": row["drive_display_name"] or "",
                "drive_health": row["drive_health"] or "",
                "moved_to_nas": row["moved_to_nas"] or "",
                "folder_name": row["folder_name"] or "",
                "effective_size_gb": round(float(row["effective_size_gb"] or 0.0), 2),
                "cleanup_status": row["cleanup_status"] or "",
                "nas_ingest_status": row["nas_ingest_status"] or "",
                "project_slug": row["project_slug"] or "",
                "project_name": row["project_name"] or "",
                "parsed_year": str(row["parsed_year"]) if row["parsed_year"] is not None else None,
                "parsed_city": row["parsed_city"],
                "updated_by": row["updated_by"] or "",
                "notes": row["notes"] or "",
            }
        )

    return {
        "query": q,
        "total": len(matched),
        "matches": matched[:limit],
    }


@router.get("/saved-filters")
def list_saved_filters(
    request: Request,
    session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = conn.execute(
            "SELECT * FROM saved_filters WHERE user_id = ? ORDER BY created_at DESC, id DESC",
            (session.user_id,),
        ).fetchall()
    return {"filters": [_serialize_saved_filter(row) for row in rows]}


@router.post("/saved-filters", status_code=201)
def create_saved_filter(
    body: SavedFilterCreate,
    request: Request,
    session: AuthenticatedSession = Depends(current_session),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_saved_filter", limit=60)

    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            existing_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM saved_filters WHERE user_id = ?",
                    (session.user_id,),
                ).fetchone()[0]
            )
            if existing_count >= _MAX_SAVED_FILTERS_PER_USER:
                conn.rollback()
                raise HTTPException(
                    status_code=400,
                    detail=f"Maximum of {_MAX_SAVED_FILTERS_PER_USER} saved filter presets per user reached",
                )

            now = utc_now_iso()
            cursor = conn.execute(
                """
                INSERT INTO saved_filters(
                    user_id, name, query, kind, people_ids_json, project_slug, year, city, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    session.user_id,
                    body.name,
                    body.query.strip(),
                    body.kind.strip() or "all",
                    json.dumps(body.people_ids),
                    body.project_slug.strip(),
                    body.year.strip(),
                    body.city.strip(),
                    now,
                ),
            )
            filter_id = int(cursor.lastrowid)
            record_audit(
                conn,
                actor_user_id=session.user_id,
                actor_email=session.email,
                action="catalog.saved_filter.created",
                target_type="saved_filter",
                target_id=filter_id,
                details={"name": body.name},
            )
            created = conn.execute(
                "SELECT * FROM saved_filters WHERE id = ?",
                (filter_id,),
            ).fetchone()
            conn.commit()
        except HTTPException:
            raise
        except sqlite3.Error as exc:
            if conn.in_transaction:
                conn.rollback()
            raise HTTPException(status_code=500, detail="Failed to save filter preset") from exc

    _try_auth_audit(request, session, "catalog.saved_filter.created")
    return {"filter": _serialize_saved_filter(created)}


@router.delete("/saved-filters/{filter_id}")
def delete_saved_filter(
    filter_id: int,
    request: Request,
    session: AuthenticatedSession = Depends(current_session),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_saved_filter", limit=60)

    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            cursor = conn.execute(
                "DELETE FROM saved_filters WHERE id = ? AND user_id = ?",
                (filter_id, session.user_id),
            )
            if cursor.rowcount == 0:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Saved filter not found")

            record_audit(
                conn,
                actor_user_id=session.user_id,
                actor_email=session.email,
                action="catalog.saved_filter.deleted",
                target_type="saved_filter",
                target_id=filter_id,
                details={},
            )
            conn.commit()
        except HTTPException:
            raise
        except sqlite3.Error as exc:
            if conn.in_transaction:
                conn.rollback()
            raise HTTPException(status_code=500, detail="Failed to delete saved filter preset") from exc

    _try_auth_audit(request, session, "catalog.saved_filter.deleted")
    return {"deleted": True, "id": filter_id}


def _slugify(value: str) -> str:
    slug = _SLUG_NON_ALNUM_RE.sub("-", value.strip().lower()).strip("-")
    return slug or "unknown"


def _timeline_year_sort_key(year_label: str) -> tuple[int, int, str]:
    if year_label == "Undated":
        return (2, 0, year_label)
    if year_label.isdigit() and len(year_label) == 4:
        return (0, -int(year_label), year_label)
    return (1, 0, year_label)


_MONTH_LABELS = (
    "",
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
)


def _serialize_catalog_folder_entry(row: sqlite3.Row) -> dict[str, Any]:
    parsed_year_raw = str(row["parsed_year"]).strip() if row["parsed_year"] is not None else ""
    parsed_city_raw = (row["parsed_city"] or "").strip()
    entry: dict[str, Any] = {
        "folder_id": int(row["folder_id"]),
        "drive_id": int(row["drive_id"]),
        "sheet_name": row["sheet_name"] or "",
        "drive_display_name": row["drive_display_name"] or "",
        "drive_health": row["drive_health"] or "",
        "moved_to_nas": row["moved_to_nas"] or "",
        "folder_name": row["folder_name"] or "",
        "effective_size_gb": round(float(row["effective_size_gb"] or 0.0), 2),
        "cleanup_status": row["cleanup_status"] or "",
        "nas_ingest_status": row["nas_ingest_status"] or "",
        "project_slug": row["project_slug"] or "",
        "project_name": row["project_name"] or "",
        "parsed_year": parsed_year_raw or None,
        "parsed_city": parsed_city_raw or None,
        "updated_by": row["updated_by"] or "",
        "notes": row["notes"] or "",
    }
    parsed_month = row["parsed_month"] if "parsed_month" in row.keys() else None
    if parsed_month is not None:
        entry["parsed_month"] = int(parsed_month)
    return entry


def _query_joined_catalog_folders(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    return conn.execute(
        """
        SELECT
            f.id AS folder_id,
            f.drive_id,
            d.sheet_name,
            d.display_name AS drive_display_name,
            d.health AS drive_health,
            d.moved_to_nas,
            f.folder_name,
            f.effective_size_gb,
            f.cleanup_status,
            f.nas_ingest_status,
            f.project_slug,
            f.project_name,
            f.parsed_year,
            f.parsed_month,
            f.parsed_city,
            f.updated_by,
            f.notes
        FROM drive_folders f
        JOIN drives d ON d.id = f.drive_id
        ORDER BY COALESCE(f.effective_size_gb, 0.0) DESC, f.folder_name ASC, f.id ASC
        """
    ).fetchall()


@router.get("/timeline")
def catalog_timeline(
    request: Request,
    project: str = "",
    city: str = "",
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = _query_joined_catalog_folders(conn)

    project_filter = project.strip().lower()
    city_filter = city.strip().lower()

    buckets: dict[str, dict[str, Any]] = {}
    total_folders = 0
    total_gb_all = 0.0

    for row in rows:
        if project_filter:
            slug_val = (row["project_slug"] or "").strip().lower()
            name_val = (row["project_name"] or "").strip().lower()
            if project_filter not in (slug_val, name_val):
                continue
        if city_filter:
            city_val = (row["parsed_city"] or "").strip().lower()
            if not city_val or (city_val != city_filter and _slugify(city_val) != city_filter):
                continue

        entry = _serialize_catalog_folder_entry(row)
        year_key = entry["parsed_year"] if entry["parsed_year"] else "Undated"
        bucket = buckets.setdefault(
            year_key,
            {
                "year": year_key,
                "drive_ids": set(),
                "total_gb": 0.0,
                "projects": set(),
                "cities": set(),
                "months": {},
                "folders": [],
            },
        )

        size_gb = float(row["effective_size_gb"] or 0.0)
        total_folders += 1
        total_gb_all += size_gb

        bucket["drive_ids"].add(entry["drive_id"])
        bucket["total_gb"] += size_gb
        project_label = (entry["project_name"] or entry["project_slug"]).strip()
        if project_label:
            bucket["projects"].add(project_label)
        if entry["parsed_city"]:
            bucket["cities"].add(entry["parsed_city"])

        parsed_month = row["parsed_month"] if "parsed_month" in row.keys() else None
        month_key = int(parsed_month) if parsed_month is not None and 1 <= int(parsed_month) <= 12 else None
        m_bucket = bucket["months"].setdefault(month_key, {"folder_count": 0, "total_gb": 0.0})
        m_bucket["folder_count"] += 1
        m_bucket["total_gb"] += size_gb

        bucket["folders"].append(entry)

    years_payload: list[dict[str, Any]] = []
    for _, bucket in sorted(buckets.items(), key=lambda item: _timeline_year_sort_key(item[0])):
        year_str = bucket["year"]
        is_dated_year = year_str.isdigit() and len(year_str) == 4
        year_int = int(year_str) if is_dated_year else None
        date_from = f"{year_str}-01-01" if is_dated_year else None
        date_to = f"{year_str}-12-31" if is_dated_year else None

        months_list: list[dict[str, Any]] = []
        month_keys = sorted(
            bucket["months"].keys(),
            key=lambda m: (1, 99) if m is None else (0, m),
        )
        for m_key in month_keys:
            m_stats = bucket["months"][m_key]
            if m_key is not None and year_int is not None:
                last_day = calendar.monthrange(year_int, m_key)[1]
                m_from = f"{year_int:04d}-{m_key:02d}-01"
                m_to = f"{year_int:04d}-{m_key:02d}-{last_day:02d}"
                label = _MONTH_LABELS[m_key]
            else:
                m_from = None
                m_to = None
                label = _MONTH_LABELS[m_key] if m_key is not None else "Undated"
            months_list.append(
                {
                    "month": m_key,
                    "label": label,
                    "folder_count": m_stats["folder_count"],
                    "total_gb": round(m_stats["total_gb"], 2),
                    "date_from": m_from,
                    "date_to": m_to,
                }
            )

        years_payload.append(
            {
                "year": year_str,
                "date_from": date_from,
                "date_to": date_to,
                "folder_count": len(bucket["folders"]),
                "drive_count": len(bucket["drive_ids"]),
                "total_gb": round(bucket["total_gb"], 2),
                "projects": sorted(bucket["projects"]),
                "cities": sorted(bucket["cities"]),
                "months": months_list,
                "folders": bucket["folders"],
            }
        )

    return {
        "total_folders": total_folders,
        "total_gb": round(total_gb_all, 2),
        "years": years_payload,
    }


@router.get("/places")
def catalog_places(
    request: Request,
    project: str = "",
    year: str = "",
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = _query_joined_catalog_folders(conn)

    project_filter = project.strip().lower()
    year_filter = year.strip()
    year_filter_lower = year_filter.lower()

    buckets: dict[str, dict[str, Any]] = {}
    total_placed_folders = 0
    unplaced_folder_count = 0

    for row in rows:
        if project_filter:
            slug_val = (row["project_slug"] or "").strip().lower()
            name_val = (row["project_name"] or "").strip().lower()
            if project_filter not in (slug_val, name_val):
                continue
        if year_filter:
            year_val = str(row["parsed_year"]).strip() if row["parsed_year"] is not None else ""
            if year_filter_lower == "undated":
                if year_val:
                    continue
            elif year_val != year_filter:
                continue

        entry = _serialize_catalog_folder_entry(row)
        city_name = entry["parsed_city"]
        if not city_name:
            unplaced_folder_count += 1
            continue

        total_placed_folders += 1
        city_key = city_name.lower()
        bucket = buckets.setdefault(
            city_key,
            {
                "city": city_name,
                "slug": _slugify(city_name),
                "drive_ids": set(),
                "total_gb": 0.0,
                "years": set(),
                "projects": set(),
                "folders": [],
            },
        )

        size_gb = float(row["effective_size_gb"] or 0.0)
        bucket["drive_ids"].add(entry["drive_id"])
        bucket["total_gb"] += size_gb
        if entry["parsed_year"]:
            bucket["years"].add(entry["parsed_year"])
        project_label = (entry["project_name"] or entry["project_slug"]).strip()
        if project_label:
            bucket["projects"].add(project_label)
        bucket["folders"].append(entry)

    places_payload = [
        {
            "city": bucket["city"],
            "slug": bucket["slug"],
            "folder_count": len(bucket["folders"]),
            "drive_count": len(bucket["drive_ids"]),
            "total_gb": round(bucket["total_gb"], 2),
            "years": sorted(bucket["years"]),
            "projects": sorted(bucket["projects"]),
            "folders": bucket["folders"],
        }
        for bucket in buckets.values()
    ]
    places_payload.sort(key=lambda item: (-item["total_gb"], -item["folder_count"], item["city"].lower()))

    return {
        "total_places": len(places_payload),
        "total_placed_folders": total_placed_folders,
        "unplaced_folder_count": unplaced_folder_count,
        "places": places_payload,
    }


def _normalize_duplicate_folder_name(name: str | None) -> str:
    if not name:
        return ""
    return _DUP_NON_ALNUM_RE.sub(" ", name.lower()).strip()


def _is_freefilesync_verified(value: str | None) -> bool:
    if not value:
        return False
    lower = value.strip().lower()
    if lower in ("no", "n", "false", "0", "pending", "not started", "in progress", "blocked", "partial", "todo", "to do"):
        return False
    return (
        lower in ("yes", "y", "true", "done", "1", "verified", "complete", "completed", "synced")
        or lower.startswith(("yes", "done", "verif", "complet", "sync"))
    )


def _extract_copy_target_tokens(sheet_name: str, display_name: str) -> list[str]:
    targets: list[str] = []
    for raw in (sheet_name, display_name):
        text = (raw or "").strip()
        if not text:
            continue
        for pattern in (_COPY_PREFIX_RE, _COPY_NUM_CODE_RE, _COPY_SUFFIX_RE):
            match = pattern.match(text)
            if match:
                candidate = _normalize_duplicate_folder_name(match.group(1))
                if candidate and candidate not in targets:
                    targets.append(candidate)
    return targets


def _drive_lookup_keys(sheet_name: str, display_name: str) -> set[str]:
    keys: set[str] = set()
    for raw in (sheet_name, display_name):
        norm = _normalize_duplicate_folder_name(raw)
        if norm:
            keys.add(norm)
        for token in _DRIVE_CODE_TOKEN_RE.findall(raw or ""):
            keys.add(token.lower())
    return keys


@router.get("/duplicates")
def catalog_duplicates(
    request: Request,
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        drive_rows = conn.execute("SELECT * FROM drives ORDER BY id ASC").fetchall()
        folder_rows = _query_joined_catalog_folders(conn)

    drives_by_id: dict[int, sqlite3.Row] = {int(row["id"]): row for row in drive_rows}

    # Group active, non-deleted, positive-size folders by normalized name
    grouped_folders: dict[str, list[dict[str, Any]]] = {}
    folders_by_drive: dict[int, dict[str, float]] = {did: {} for did in drives_by_id}

    for row in folder_rows:
        cleanup_status = (row["cleanup_status"] or "").strip()
        if cleanup_status.lower() == "deleted":
            continue
        size_gb = float(row["effective_size_gb"] or 0.0)
        if size_gb <= 0.0:
            continue
        norm_name = _normalize_duplicate_folder_name(row["folder_name"])
        if not norm_name:
            continue

        drive_id = int(row["drive_id"])
        copy_entry = {
            "folder_id": int(row["folder_id"]),
            "drive_id": drive_id,
            "sheet_name": row["sheet_name"] or "",
            "drive_display_name": row["drive_display_name"] or "",
            "drive_health": row["drive_health"] or "",
            "moved_to_nas": row["moved_to_nas"] or "",
            "folder_name": row["folder_name"] or "",
            "effective_size_gb": round(size_gb, 2),
            "cleanup_status": cleanup_status,
            "nas_ingest_status": (row["nas_ingest_status"] or "").strip(),
            "_project_slug": row["project_slug"] or "",
            "_project_name": row["project_name"] or "",
        }
        grouped_folders.setdefault(norm_name, []).append(copy_entry)

        drive_map = folders_by_drive.setdefault(drive_id, {})
        if norm_name not in drive_map or size_gb > drive_map[norm_name]:
            drive_map[norm_name] = size_gb

    folder_duplicates: list[dict[str, Any]] = []
    for norm_name, copies in grouped_folders.items():
        distinct_drives = {c["drive_id"] for c in copies}
        if len(distinct_drives) < 2:
            continue
        copies.sort(key=lambda c: (-c["effective_size_gb"], c["sheet_name"].lower(), c["folder_id"]))
        sizes = [c["effective_size_gb"] for c in copies]
        max_gb = max(sizes)
        total_gb = sum(sizes)
        reclaimable_gb = round(total_gb - max_gb, 2)

        canonical = copies[0]
        project_slug = canonical["_project_slug"]
        project_name = canonical["_project_name"]
        for c in copies:
            if c["_project_slug"] and c["_project_slug"] != "other":
                project_slug = c["_project_slug"]
                project_name = c["_project_name"] or c["_project_slug"]
                break

        public_copies = [
            {
                "folder_id": c["folder_id"],
                "drive_id": c["drive_id"],
                "sheet_name": c["sheet_name"],
                "drive_display_name": c["drive_display_name"],
                "drive_health": c["drive_health"],
                "moved_to_nas": c["moved_to_nas"],
                "folder_name": c["folder_name"],
                "effective_size_gb": c["effective_size_gb"],
                "cleanup_status": c["cleanup_status"],
                "nas_ingest_status": c["nas_ingest_status"],
            }
            for c in copies
        ]

        folder_duplicates.append(
            {
                "normalized_name": norm_name,
                "display_name": canonical["folder_name"],
                "project_slug": project_slug,
                "project_name": project_name,
                "drive_count": len(distinct_drives),
                "copy_count": len(public_copies),
                "total_gb": round(total_gb, 2),
                "reclaimable_gb": reclaimable_gb,
                "copies": public_copies,
            }
        )

    folder_duplicates.sort(
        key=lambda item: (-item["reclaimable_gb"], -item["drive_count"], item["display_name"].lower(), item["normalized_name"])
    )

    # Detect drive copy-pairs (name pattern match first, then >=2 shared folders & >=50% overlap on smaller drive)
    copy_targets_by_drive: dict[int, list[str]] = {}
    lookup_keys_by_drive: dict[int, set[str]] = {}
    for did, drow in drives_by_id.items():
        sheet = drow["sheet_name"] or ""
        display = drow["display_name"] or ""
        copy_targets_by_drive[did] = _extract_copy_target_tokens(sheet, display)
        lookup_keys_by_drive[did] = _drive_lookup_keys(sheet, display)

    def _shared_stats(d1_id: int, d2_id: int) -> tuple[int, float]:
        f1 = folders_by_drive.get(d1_id, {})
        f2 = folders_by_drive.get(d2_id, {})
        shared_names = set(f1.keys()) & set(f2.keys())
        shared_gb = sum(min(f1[name], f2[name]) for name in shared_names)
        return len(shared_names), round(shared_gb, 2)

    def _build_pair(primary: sqlite3.Row, copy_drive: sqlite3.Row, reason: str) -> dict[str, Any]:
        p_id = int(primary["id"])
        c_id = int(copy_drive["id"])
        shared_count, shared_gb = _shared_stats(p_id, c_id)
        ffs = (copy_drive["freefilesync_done"] or "").strip() or (primary["freefilesync_done"] or "").strip()
        return {
            "primary_drive_id": p_id,
            "primary_sheet_name": primary["sheet_name"] or "",
            "primary_health": primary["health"] or "",
            "primary_utilised_gb": round(float(primary["utilised_gb"] or 0.0), 2),
            "copy_drive_id": c_id,
            "copy_sheet_name": copy_drive["sheet_name"] or "",
            "copy_health": copy_drive["health"] or "",
            "copy_utilised_gb": round(float(copy_drive["utilised_gb"] or 0.0), 2),
            "shared_folder_count": shared_count,
            "shared_gb": shared_gb,
            "freefilesync_done": ffs,
            "match_reason": reason,
        }

    seen_pairs: set[frozenset[int]] = set()
    drive_copy_pairs: list[dict[str, Any]] = []

    # 1. Name-pattern copy/backup drives
    for copy_id, targets in copy_targets_by_drive.items():
        if not targets:
            continue
        copy_drive = drives_by_id[copy_id]
        matched_primary: sqlite3.Row | None = None
        for target in targets:
            candidates = [
                drives_by_id[did]
                for did in drives_by_id
                if did != copy_id and target in lookup_keys_by_drive[did]
            ]
            if not candidates:
                continue
            # Prefer a candidate that is not itself a copy/backup drive, then exact sheet match, then lowest id
            candidates.sort(
                key=lambda row: (
                    1 if copy_targets_by_drive[int(row["id"])] else 0,
                    0 if _normalize_duplicate_folder_name(row["sheet_name"]) == target else 1,
                    int(row["id"]),
                )
            )
            matched_primary = candidates[0]
            break

        if matched_primary is not None:
            pair_key = frozenset((int(matched_primary["id"]), copy_id))
            if pair_key not in seen_pairs:
                seen_pairs.add(pair_key)
                drive_copy_pairs.append(_build_pair(matched_primary, copy_drive, "Name pattern match"))

    # 2. Folder-overlap copy pairs (>=2 shared folders and >=50% overlap on smaller drive)
    drive_ids = sorted(drives_by_id.keys())
    for idx, d1_id in enumerate(drive_ids):
        f1 = folders_by_drive.get(d1_id, {})
        if len(f1) < 2:
            continue
        for d2_id in drive_ids[idx + 1 :]:
            pair_key = frozenset((d1_id, d2_id))
            if pair_key in seen_pairs:
                continue
            f2 = folders_by_drive.get(d2_id, {})
            if len(f2) < 2:
                continue
            shared_count = len(set(f1.keys()) & set(f2.keys()))
            min_count = min(len(f1), len(f2))
            if shared_count >= 2 and min_count > 0 and (shared_count / min_count) >= 0.5:
                seen_pairs.add(pair_key)
                d1 = drives_by_id[d1_id]
                d2 = drives_by_id[d2_id]
                rank1 = (len(f1), float(d1["utilised_gb"] or 0.0), -d1_id)
                rank2 = (len(f2), float(d2["utilised_gb"] or 0.0), -d2_id)
                primary, copy_drive = (d1, d2) if rank1 >= rank2 else (d2, d1)
                overlap_pct = round((shared_count / min_count) * 100)
                drive_copy_pairs.append(
                    _build_pair(primary, copy_drive, f"Folder overlap ({overlap_pct}%)")
                )

    drive_copy_pairs.sort(
        key=lambda item: (
            -item["shared_gb"],
            -item["shared_folder_count"],
            item["primary_sheet_name"].lower(),
            item["copy_sheet_name"].lower(),
        )
    )

    unverified_copy_pairs = sum(
        1 for pair in drive_copy_pairs if not _is_freefilesync_verified(pair["freefilesync_done"])
    )

    return {
        "summary": {
            "duplicate_group_count": len(folder_duplicates),
            "duplicate_folder_copies": sum(group["copy_count"] for group in folder_duplicates),
            "reclaimable_gb": round(sum(group["reclaimable_gb"] for group in folder_duplicates), 2),
            "copy_pair_count": len(drive_copy_pairs),
            "unverified_copy_pairs": unverified_copy_pairs,
        },
        "folder_duplicates": folder_duplicates,
        "drive_copy_pairs": drive_copy_pairs,
    }


@router.post("/reclassify")
def reclassify_catalog_folders(
    request: Request,
    session: AuthenticatedSession = Depends(require_roles(*_WRITE_ROLES)),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_write", limit=60)

    db_path = _resolve_db_path(request)
    init_db(db_path)
    now = utc_now_iso()
    total_folders = 0
    updated_count = 0
    distinct_projects: set[str] = set()

    with closing(connect(db_path)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            rows = conn.execute(
                """
                SELECT
                    f.id,
                    f.folder_name,
                    f.project_slug,
                    f.project_name,
                    f.parsed_year,
                    f.parsed_month,
                    f.parsed_city,
                    d.display_name,
                    d.drive_footage
                FROM drive_folders f
                JOIN drives d ON d.id = f.drive_id
                ORDER BY f.id ASC
                """
            ).fetchall()
            total_folders = len(rows)

            for row in rows:
                classified = classify_folder(
                    row["folder_name"] or "",
                    drive_name=row["display_name"] or "",
                    drive_footage=row["drive_footage"] or "",
                )
                distinct_projects.add(str(classified["project_slug"]))
                changed = (
                    row["project_slug"] != classified["project_slug"]
                    or row["project_name"] != classified["project_name"]
                    or row["parsed_year"] != classified["parsed_year"]
                    or row["parsed_month"] != classified["parsed_month"]
                    or row["parsed_city"] != classified["parsed_city"]
                )
                if changed:
                    conn.execute(
                        """
                        UPDATE drive_folders
                        SET project_slug = ?, project_name = ?, parsed_year = ?,
                            parsed_month = ?, parsed_city = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            classified["project_slug"],
                            classified["project_name"],
                            classified["parsed_year"],
                            classified["parsed_month"],
                            classified["parsed_city"],
                            now,
                            int(row["id"]),
                        ),
                    )
                    updated_count += 1

            record_audit(
                conn,
                actor_user_id=session.user_id,
                actor_email=session.email,
                action="catalog.reclassify",
                target_type="folders",
                target_id=str(total_folders),
                details={
                    "total_folders": total_folders,
                    "updated_count": updated_count,
                    "project_count": len(distinct_projects),
                },
            )
            conn.commit()
        except sqlite3.Error as exc:
            if conn.in_transaction:
                conn.rollback()
            raise HTTPException(status_code=500, detail="Failed to reclassify catalog folders") from exc

    _try_auth_audit(request, session, "catalog.reclassify")
    return {
        "total_folders": total_folders,
        "updated_count": updated_count,
        "project_count": len(distinct_projects),
    }


_STALE_VERIFICATION_DAYS = 180


def _is_stale_verification(last_verified_date: str | None, is_dead_asset: bool, *, today: date | None = None) -> bool:
    if is_dead_asset:
        return False
    raw = (last_verified_date or "").strip()
    if not raw:
        return True
    ref_today = today or datetime.now(timezone.utc).date()
    try:
        parsed = date.fromisoformat(raw[:10])
    except ValueError:
        return True
    return (ref_today - parsed).days > _STALE_VERIFICATION_DAYS


def _serialize_equipment(row: sqlite3.Row, *, today: date | None = None) -> dict[str, Any]:
    is_dead = bool(row["is_dead_asset"])
    return {
        "id": int(row["id"]),
        "sheet_name": row["sheet_name"],
        "location_group": row["location_group"],
        "category": row["category"],
        "item_name": row["item_name"],
        "usage_freq": row["usage_freq"],
        "quantity": row["quantity"],
        "serial_number": row["serial_number"],
        "warranty_expiry": row["warranty_expiry"],
        "dimensions": row["dimensions"],
        "status": row["status"],
        "issue": row["issue"],
        "physical_location": row["physical_location"],
        "last_verified_date": row["last_verified_date"],
        "assigned_to": row["assigned_to"],
        "verified_by": row["verified_by"],
        "doc_link": row["doc_link"],
        "po_number": row["po_number"],
        "invoice_number": row["invoice_number"],
        "comments": row["comments"],
        "is_dead_asset": is_dead,
        "is_stale_verification": _is_stale_verification(row["last_verified_date"], is_dead, today=today),
        "linked_drive_id": row["linked_drive_id"],
        "linked_ssd_id": row["linked_ssd_id"],
        "updated_at": row["updated_at"],
    }


def _filter_equipment_items(
    rows: list[sqlite3.Row],
    *,
    q: str = "",
    location: str = "",
    category: str = "",
    status: str = "",
    stale_only: bool = False,
    include_dead: bool = False,
    today: date | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int], list[str], list[str]]:
    ref_today = today or datetime.now(timezone.utc).date()
    tokens = [tok.lower() for tok in q.strip().split() if tok.strip()]
    loc_filter = location.strip().lower()
    cat_filter = category.strip().lower()
    status_filter = status.strip().lower()

    summary = {
        "total": len(rows),
        "good": 0,
        "needs_servicing": 0,
        "missing": 0,
        "dead": 0,
        "stale_verification": 0,
        "linked_storage": 0,
    }
    locations_set: set[str] = set()
    categories_set: set[str] = set()
    matched: list[dict[str, Any]] = []

    for row in rows:
        item = _serialize_equipment(row, today=ref_today)
        if item["location_group"]:
            locations_set.add(item["location_group"])
        if item["category"]:
            categories_set.add(item["category"])

        st = item["status"]
        if item["is_dead_asset"] or st == "Broken / Dead":
            summary["dead"] += 1
        elif st in ("Good", "Working"):
            summary["good"] += 1
        elif st == "Needs Servicing":
            summary["needs_servicing"] += 1
        elif st == "Missing":
            summary["missing"] += 1

        if item["is_stale_verification"]:
            summary["stale_verification"] += 1
        if item["linked_drive_id"] is not None or item["linked_ssd_id"] is not None:
            summary["linked_storage"] += 1

        # Apply query filters
        allow_dead_via_filter = (
            include_dead
            or loc_filter == "dead / discarded"
            or status_filter == "broken / dead"
        )
        if item["is_dead_asset"] and not allow_dead_via_filter:
            continue
        if loc_filter and item["location_group"].lower() != loc_filter:
            continue
        if cat_filter and item["category"].lower() != cat_filter:
            continue
        if status_filter and item["status"].lower() != status_filter:
            continue
        if stale_only and not item["is_stale_verification"]:
            continue
        if tokens:
            haystacks = (
                item["item_name"].lower(),
                item["serial_number"].lower(),
                item["category"].lower(),
                item["location_group"].lower(),
                item["physical_location"].lower(),
                item["assigned_to"].lower(),
                item["issue"].lower(),
                item["comments"].lower(),
                item["po_number"].lower(),
                item["invoice_number"].lower(),
                item["sheet_name"].lower(),
            )
            if not all(any(tok in field for field in haystacks) for tok in tokens):
                continue

        matched.append(item)

    return matched, summary, sorted(locations_set), sorted(categories_set)


@router.get("/equipment")
def list_equipment(
    request: Request,
    q: str = "",
    location: str = "",
    category: str = "",
    status: str = "",
    stale_only: bool = False,
    include_dead: bool = False,
    _session: AuthenticatedSession = Depends(current_session),
) -> dict[str, Any]:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = conn.execute("SELECT * FROM equipment_items ORDER BY id ASC").fetchall()

    items, summary, locations, categories = _filter_equipment_items(
        rows,
        q=q,
        location=location,
        category=category,
        status=status,
        stale_only=stale_only,
        include_dead=include_dead,
    )
    return {
        "items": items,
        "summary": summary,
        "locations": locations,
        "categories": categories,
    }


@router.get("/equipment/export.csv")
def export_equipment_csv(
    request: Request,
    q: str = "",
    location: str = "",
    category: str = "",
    status: str = "",
    stale_only: bool = False,
    include_dead: bool = True,
    _session: AuthenticatedSession = Depends(current_session),
) -> Response:
    _require_enabled()
    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        rows = conn.execute("SELECT * FROM equipment_items ORDER BY id ASC").fetchall()

    items, _, _, _ = _filter_equipment_items(
        rows,
        q=q,
        location=location,
        category=category,
        status=status,
        stale_only=stale_only,
        include_dead=include_dead,
    )

    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "id",
            "sheet_name",
            "location_group",
            "category",
            "item_name",
            "usage_freq",
            "quantity",
            "serial_number",
            "warranty_expiry",
            "dimensions",
            "status",
            "issue",
            "physical_location",
            "last_verified_date",
            "assigned_to",
            "verified_by",
            "doc_link",
            "po_number",
            "invoice_number",
            "comments",
            "is_dead_asset",
            "linked_drive_id",
            "linked_ssd_id",
        ]
    )
    for item in items:
        writer.writerow(
            [
                _csv_safe_cell(item["id"]),
                _csv_safe_cell(item["sheet_name"]),
                _csv_safe_cell(item["location_group"]),
                _csv_safe_cell(item["category"]),
                _csv_safe_cell(item["item_name"]),
                _csv_safe_cell(item["usage_freq"]),
                _csv_safe_cell(item["quantity"]),
                _csv_safe_cell(item["serial_number"]),
                _csv_safe_cell(item["warranty_expiry"]),
                _csv_safe_cell(item["dimensions"]),
                _csv_safe_cell(item["status"]),
                _csv_safe_cell(item["issue"]),
                _csv_safe_cell(item["physical_location"]),
                _csv_safe_cell(item["last_verified_date"]),
                _csv_safe_cell(item["assigned_to"]),
                _csv_safe_cell(item["verified_by"]),
                _csv_safe_cell(item["doc_link"]),
                _csv_safe_cell(item["po_number"]),
                _csv_safe_cell(item["invoice_number"]),
                _csv_safe_cell(item["comments"]),
                _csv_safe_cell("Yes" if item["is_dead_asset"] else "No"),
                _csv_safe_cell(item["linked_drive_id"]),
                _csv_safe_cell(item["linked_ssd_id"]),
            ]
        )

    return Response(
        content=buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="iihs-equipment-inventory.csv"',
            "Cache-Control": "private, no-store",
        },
    )


@router.post("/import-equipment")
async def import_equipment_workbook(
    request: Request,
    session: AuthenticatedSession = Depends(require_roles(*_WRITE_ROLES)),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_import", limit=15)

    content_type = request.headers.get("content-type", "")
    body = await _read_bounded_body(request, _MAX_MULTIPART_BYTES)
    if "multipart/form-data" in content_type.lower():
        filename, payload = _extract_multipart_file(content_type, body)
    else:
        filename = request.query_params.get("filename") or request.headers.get("x-filename", "")
        payload = body

    db_path = _resolve_db_path(request)
    try:
        result = import_equipment_bytes(
            db_path=db_path,
            filename=filename,
            payload=payload,
            actor_user_id=session.user_id,
            actor_email=session.email,
        )
    except CatalogImportError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    _try_auth_audit(request, session, "catalog.equipment.import")
    return {"import": result}


@router.patch("/equipment/{item_id}")
def update_equipment_item(
    item_id: int,
    body: EquipmentPatch,
    request: Request,
    session: AuthenticatedSession = Depends(require_roles(*_WRITE_ROLES)),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_write", limit=60)

    updates = body.model_dump(exclude_unset=True)
    if "status" in updates and updates["status"] is not None:
        updates["status"] = normalize_equipment_status(updates["status"])
    if "last_verified_date" in updates and updates["last_verified_date"] is not None:
        updates["last_verified_date"] = normalize_equipment_date(updates["last_verified_date"])

    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT * FROM equipment_items WHERE id = ?", (item_id,)).fetchone()
            if row is None:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Equipment item not found")

            clean_updates: dict[str, Any] = {
                k: (v if v is not None else "") for k, v in updates.items()
            }
            if "status" in clean_updates and clean_updates["status"] == "Broken / Dead":
                clean_updates["is_dead_asset"] = 1
            elif "status" in clean_updates and clean_updates["status"] in ("Good", "Working", "Needs Servicing", "Missing"):
                clean_updates["is_dead_asset"] = 0

            now = utc_now_iso()
            set_clauses = [f"{col} = ?" for col in clean_updates.keys()]
            params: list[Any] = list(clean_updates.values())
            set_clauses.append("updated_at = ?")
            params.extend([now, item_id])

            conn.execute(f"UPDATE equipment_items SET {', '.join(set_clauses)} WHERE id = ?", params)
            record_audit(
                conn,
                actor_user_id=session.user_id,
                actor_email=session.email,
                action="catalog.equipment.updated",
                target_type="equipment",
                target_id=item_id,
                details={"fields": sorted(clean_updates.keys())},
            )
            updated = conn.execute("SELECT * FROM equipment_items WHERE id = ?", (item_id,)).fetchone()
            conn.commit()
        except HTTPException:
            raise
        except sqlite3.Error as exc:
            if conn.in_transaction:
                conn.rollback()
            raise HTTPException(status_code=500, detail="Failed to update equipment item") from exc

    _try_auth_audit(request, session, "catalog.equipment.updated")
    return {"item": _serialize_equipment(updated)}


@router.post("/equipment/{item_id}/verify")
def verify_equipment_item(
    item_id: int,
    request: Request,
    body: EquipmentVerifyRequest | None = Body(default=None),
    session: AuthenticatedSession = Depends(require_roles(*_WRITE_ROLES)),
    _csrf: None = Depends(require_csrf),
    auth_db: sqlite3.Connection = Depends(get_db),
) -> dict[str, Any]:
    _require_enabled()
    _enforce_write_rate_limit(auth_db, session, category="catalog_write", limit=60)

    verified_by = (
        body.verified_by.strip()
        if body is not None and body.verified_by and body.verified_by.strip()
        else session.email
    )
    today_iso = datetime.now(timezone.utc).date().isoformat()
    now = utc_now_iso()

    db_path = _resolve_db_path(request)
    init_db(db_path)
    with closing(connect(db_path)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT * FROM equipment_items WHERE id = ?", (item_id,)).fetchone()
            if row is None:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Equipment item not found")

            conn.execute(
                """
                UPDATE equipment_items
                SET last_verified_date = ?, verified_by = ?, updated_at = ?
                WHERE id = ?
                """,
                (today_iso, verified_by, now, item_id),
            )
            record_audit(
                conn,
                actor_user_id=session.user_id,
                actor_email=session.email,
                action="catalog.equipment.verified",
                target_type="equipment",
                target_id=item_id,
                details={"last_verified_date": today_iso, "verified_by": verified_by},
            )
            updated = conn.execute("SELECT * FROM equipment_items WHERE id = ?", (item_id,)).fetchone()
            conn.commit()
        except HTTPException:
            raise
        except sqlite3.Error as exc:
            if conn.in_transaction:
                conn.rollback()
            raise HTTPException(status_code=500, detail="Failed to verify equipment item") from exc

    _try_auth_audit(request, session, "catalog.equipment.verified")
    return {"item": _serialize_equipment(updated)}
