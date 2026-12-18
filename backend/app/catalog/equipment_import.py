"""Stdlib-only .xlsx parser and transactional importer for IIHS Equipment Inventory."""

from __future__ import annotations

import os
import re
import sqlite3
from datetime import datetime, timedelta
from typing import Any

from app.catalog.db import connect, init_db, record_audit, utc_now_iso
from app.catalog.excel_import import (
    CatalogImportError,
    _clean_text,
    _is_formula_error,
    parse_xlsx_sheets,
    validate_xlsx_payload,
)

_SERIAL_NORM_RE = re.compile(r"[^A-Z0-9]+")
_NAME_NORM_RE = re.compile(r"[^a-z0-9]+")
_YYMMDD_RE = re.compile(r"^(\d{2})(\d{2})(\d{2})$")
_YYYYMMDD_RE = re.compile(r"^(\d{4})(\d{2})(\d{2})$")
_YMD_SEP_RE = re.compile(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$")
_DMY_SEP_RE = re.compile(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$")
_PURE_NUM_RE = re.compile(r"^\d+(?:\.\d+)?$")
_STORAGE_HINT_RE = re.compile(
    r"(?:hard[\s_\-]*drive|hdd|ssd|drive|lacie|drobo|seagate|toshiba|wd|western[\s_\-]*digital|"
    r"g[\s_\-]*drive|raid|nas|storage|backup|scmooc|who|rf\d|campus[\s_\-]*drive|sandisk|samsung[\s_\-]*t\d)",
    re.IGNORECASE,
)

_SKIP_SUMMARY_NAMES = frozenset({"total", "grand total", "sum", "subtotal", "sl no", "sl. no.", "sr no", "sr. no."})


def _should_skip_sheet(sheet_name: str) -> bool:
    lower = (sheet_name or "").strip().lower()
    if not lower:
        return True
    if "wishlist" in lower:
        return True
    if lower.startswith("purchase"):
        return True
    if lower == "asset id" or lower.startswith("asset id"):
        return True
    return False


def normalize_location_group(sheet_name: str) -> tuple[str, bool]:
    """Map an equipment worksheet name to (canonical location_group, is_dead_asset)."""
    lower = (sheet_name or "").strip().lower()
    if "dead" in lower or "discard" in lower:
        return "Dead / Discarded", True
    if "workstation" in lower:
        return "Workstations", False
    if "ufp" in lower:
        return "UFP", False
    if "delhi" in lower:
        return "Delhi", False
    if "chennai" in lower:
        return "Chennai", False
    if "campus" in lower or "kengeri" in lower:
        return "Kengeri Campus", False
    if "bangalore" in lower or "bengaluru" in lower or "ml equipment" in lower or "2017 equipment" in lower or lower.startswith("sheet"):
        return "Bangalore ML", False
    return "Bangalore ML", False


def normalize_equipment_status(raw: str | None, *, is_dead_asset: bool = False) -> str:
    """Normalize free-text equipment status into canonical values."""
    text = _clean_text(raw)
    if not text or _is_formula_error(text):
        return "Broken / Dead" if is_dead_asset else "Unknown"
    lower = text.lower()
    if any(k in lower for k in ("missing", "lost", "not found", "untraceable", "stolen")):
        return "Missing"
    if any(
        k in lower
        for k in (
            "broken",
            "dead",
            "discard",
            "damaged",
            "scrap",
            "defective",
            "not working",
            "non-working",
            "non working",
            "non functional",
            "faulty",
            "unusable",
            "retired",
            "condemned",
        )
    ):
        return "Broken / Dead"
    if any(
        k in lower
        for k in (
            "servicing",
            "service",
            "repair",
            "maintenance",
            "needs fix",
            "issue",
            "partial",
            "calibrate",
            "intermittent",
            "check",
        )
    ):
        return "Needs Servicing"
    if any(k in lower for k in ("good", "excellent", "new", "mint", "great", "healthy")):
        return "Good"
    if any(k in lower for k in ("working", "functional", "operational", "active", "in use", "ok", "okay", "fine")):
        return "Working"
    return "Broken / Dead" if is_dead_asset else "Unknown"


def normalize_equipment_date(raw: str | None) -> str:
    """Normalize YYMMDD (e.g. 230906 -> 2023-09-06), Excel serials, and standard date strings."""
    text = _clean_text(raw)
    if not text or _is_formula_error(text):
        return ""

    # Strip trailing .0 from numeric Excel cells like 230906.0
    numeric_candidate = text[:-2] if text.endswith(".0") and text[:-2].isdigit() else text

    m6 = _YYMMDD_RE.match(numeric_candidate)
    if m6:
        yy, mm, dd = int(m6.group(1)), int(m6.group(2)), int(m6.group(3))
        if 0 <= yy <= 40 and 1 <= mm <= 12 and 1 <= dd <= 31:
            try:
                return datetime(2000 + yy, mm, dd).strftime("%Y-%m-%d")
            except ValueError:
                pass

    m8 = _YYYYMMDD_RE.match(numeric_candidate)
    if m8:
        yyyy, mm, dd = int(m8.group(1)), int(m8.group(2)), int(m8.group(3))
        if 1995 <= yyyy <= 2040 and 1 <= mm <= 12 and 1 <= dd <= 31:
            try:
                return datetime(yyyy, mm, dd).strftime("%Y-%m-%d")
            except ValueError:
                pass

    # Excel serial dates (roughly 1995..2064)
    try:
        serial = float(text)
        if 35000 <= serial <= 60000:
            dt = datetime(1899, 12, 30) + timedelta(days=int(serial))
            return dt.strftime("%Y-%m-%d")
    except ValueError:
        pass

    m_ymd = _YMD_SEP_RE.match(text)
    if m_ymd:
        yyyy, mm, dd = int(m_ymd.group(1)), int(m_ymd.group(2)), int(m_ymd.group(3))
        if 1995 <= yyyy <= 2040 and 1 <= mm <= 12 and 1 <= dd <= 31:
            try:
                return datetime(yyyy, mm, dd).strftime("%Y-%m-%d")
            except ValueError:
                pass

    m_dmy = _DMY_SEP_RE.match(text)
    if m_dmy:
        dd, mm, yyyy = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        if 1995 <= yyyy <= 2040 and 1 <= mm <= 12 and 1 <= dd <= 31:
            try:
                return datetime(yyyy, mm, dd).strftime("%Y-%m-%d")
            except ValueError:
                pass

    return text


def _normalize_serial(value: str | None) -> str:
    if not value:
        return ""
    return _SERIAL_NORM_RE.sub("", value.strip().upper())


def _normalize_drive_key(value: str | None) -> str:
    if not value:
        return ""
    return _NAME_NORM_RE.sub(" ", value.strip().lower()).strip()


def _detect_equipment_headers(rows: dict[int, dict[int, str]]) -> tuple[int | None, dict[str, int]]:
    for row_num in sorted(rows.keys()):
        if row_num > 15:
            break
        cells = rows[row_num]
        candidate: dict[str, int] = {}
        for col, raw_val in cells.items():
            text = raw_val.strip().lower()
            if not text:
                continue
            if any(
                k in text
                for k in (
                    "item name",
                    "equipment name",
                    "equipment",
                    "item",
                    "particulars",
                    "device",
                    "asset name",
                    "workstation",
                    "description",
                    "model",
                )
            ) and "id" not in text and "serial" not in text:
                if "item_name" not in candidate:
                    candidate["item_name"] = col
            elif any(k in text for k in ("category", "type", "group")) and "category" not in candidate:
                candidate["category"] = col
            elif any(k in text for k in ("usage", "frequency", "freq")) and "usage_freq" not in candidate:
                candidate["usage_freq"] = col
            elif text in ("qty", "qty.", "quantity", "nos", "nos.", "count", "units") or "quantity" in text:
                if "quantity" not in candidate:
                    candidate["quantity"] = col
            elif any(k in text for k in ("serial", "s/n", "s.no", "asset id", "item id", "model/serial")):
                if "serial_number" not in candidate:
                    candidate["serial_number"] = col
            elif "warranty" in text and "warranty_expiry" not in candidate:
                candidate["warranty_expiry"] = col
            elif any(k in text for k in ("dimension", "weight", "size")) and "dimensions" not in candidate:
                candidate["dimensions"] = col
            elif any(k in text for k in ("status", "condition", "working")) and "status" not in candidate:
                candidate["status"] = col
            elif any(k in text for k in ("issue", "problem", "defect", "fault", "damage")) and "issue" not in candidate:
                candidate["issue"] = col
            elif any(k in text for k in ("location", "room", "cabinet", "shelf", "where", "kept")) and "physical_location" not in candidate:
                candidate["physical_location"] = col
            elif any(k in text for k in ("verified by", "checked by", "updated by")) and "verified_by" not in candidate:
                candidate["verified_by"] = col
            elif any(k in text for k in ("last verified", "verified date", "verification", "verified on", "date")):
                if "last_verified_date" not in candidate:
                    candidate["last_verified_date"] = col
            elif any(k in text for k in ("assigned", "custodian", "holder", "incharge", "in-charge", "user", "issued to", "with whom")):
                if "assigned_to" not in candidate:
                    candidate["assigned_to"] = col
            elif any(k in text for k in ("doc", "link", "photo", "image", "drive link")) and "doc_link" not in candidate:
                candidate["doc_link"] = col
            elif ("po " in text or text in ("po", "po no", "po no.", "po number", "purchase order")) and "po_number" not in candidate:
                candidate["po_number"] = col
            elif any(k in text for k in ("invoice", "bill")) and "invoice_number" not in candidate:
                candidate["invoice_number"] = col
            elif any(k in text for k in ("comment", "remark", "note")) and "comments" not in candidate:
                candidate["comments"] = col

        if len(candidate) >= 2 and "item_name" in candidate:
            return row_num, candidate

    return None, {}


def _parse_equipment_sheet(sheet_name: str, rows: dict[int, dict[int, str]]) -> list[dict[str, Any]]:
    if not rows:
        return []

    location_group, is_dead_sheet = normalize_location_group(sheet_name)
    header_row, col_map = _detect_equipment_headers(rows)

    if not col_map:
        # Fallback positional mapping for headerless sheets like Sheet15
        col_map = {
            "item_name": 0,
            "quantity": 1,
            "serial_number": 2,
            "status": 3,
            "physical_location": 4,
            "assigned_to": 5,
            "comments": 6,
        }
        start_row = min(rows.keys())
    else:
        start_row = (header_row or 0) + 1

    item_col = col_map["item_name"]
    current_category = ""
    items: list[dict[str, Any]] = []

    for row_num in sorted(rows.keys()):
        if row_num < start_row:
            continue
        cells = rows[row_num]
        non_empty_cols = {
            c: v.strip()
            for c, v in cells.items()
            if v is not None and v.strip() and not _is_formula_error(v)
        }
        if not non_empty_cols:
            continue

        # Detect section header rows (single populated text cell in col 0 or item_name column)
        if len(non_empty_cols) == 1:
            only_col, only_val = next(iter(non_empty_cols.items()))
            if only_col in (0, item_col):
                lower_val = only_val.lower()
                if lower_val not in _SKIP_SUMMARY_NAMES and not _PURE_NUM_RE.match(only_val):
                    current_category = only_val
                    continue

        item_name = _clean_text(cells.get(item_col))
        if not item_name or _is_formula_error(item_name):
            continue
        if item_name.lower() in _SKIP_SUMMARY_NAMES or _PURE_NUM_RE.match(item_name):
            continue

        def _get(field: str, default: str = "") -> str:
            col_idx = col_map.get(field)
            if col_idx is None:
                return default
            val = _clean_text(cells.get(col_idx))
            if not val or _is_formula_error(val):
                return default
            return val

        explicit_cat = _get("category")
        category = explicit_cat or current_category
        raw_status = _get("status")
        norm_status = normalize_equipment_status(raw_status, is_dead_asset=is_dead_sheet)
        is_dead_asset = 1 if (is_dead_sheet or norm_status == "Broken / Dead") else 0

        qty = _get("quantity", "1")
        if qty.endswith(".0") and qty[:-2].isdigit():
            qty = qty[:-2]

        items.append(
            {
                "sheet_name": sheet_name,
                "location_group": location_group,
                "category": category,
                "item_name": item_name,
                "usage_freq": _get("usage_freq"),
                "quantity": qty or "1",
                "serial_number": _get("serial_number"),
                "warranty_expiry": normalize_equipment_date(_get("warranty_expiry")),
                "dimensions": _get("dimensions"),
                "status": norm_status,
                "issue": _get("issue"),
                "physical_location": _get("physical_location"),
                "last_verified_date": normalize_equipment_date(_get("last_verified_date")),
                "assigned_to": _get("assigned_to"),
                "verified_by": _get("verified_by"),
                "doc_link": _get("doc_link"),
                "po_number": _get("po_number"),
                "invoice_number": _get("invoice_number"),
                "comments": _get("comments"),
                "is_dead_asset": is_dead_asset,
                "linked_drive_id": None,
                "linked_ssd_id": None,
            }
        )

    return items


def _build_storage_link_indexes(
    connection: sqlite3.Connection,
) -> tuple[dict[str, int], list[tuple[str, re.Pattern[str], int]]]:
    ssd_by_serial: dict[str, int] = {}
    for row in connection.execute("SELECT id, item_id FROM ssd_allocations").fetchall():
        norm = _normalize_serial(row["item_id"])
        if len(norm) >= 3 and norm not in ssd_by_serial:
            ssd_by_serial[norm] = int(row["id"])

    drive_keys: dict[str, int] = {}
    for row in connection.execute("SELECT id, sheet_name, display_name FROM drives ORDER BY id ASC").fetchall():
        did = int(row["id"])
        for raw_name in (row["sheet_name"], row["display_name"]):
            norm = _normalize_drive_key(raw_name)
            if len(norm) >= 2 and norm not in drive_keys:
                drive_keys[norm] = did

    # Sort longest key first so e.g. "lacie 28" matches before "lacie 2" and "c10" before "c1"
    drive_matchers: list[tuple[str, re.Pattern[str], int]] = []
    for key in sorted(drive_keys.keys(), key=len, reverse=True):
        pattern = re.compile(r"(?<![a-z0-9])" + re.escape(key) + r"(?![a-z0-9])", re.IGNORECASE)
        drive_matchers.append((key, pattern, drive_keys[key]))

    return ssd_by_serial, drive_matchers


def _match_storage_links(
    item: dict[str, Any],
    ssd_by_serial: dict[str, int],
    drive_matchers: list[tuple[str, re.Pattern[str], int]],
) -> tuple[int | None, int | None]:
    linked_ssd_id: int | None = None
    linked_drive_id: int | None = None

    norm_serial = _normalize_serial(item.get("serial_number"))
    if norm_serial and norm_serial in ssd_by_serial:
        linked_ssd_id = ssd_by_serial[norm_serial]

    norm_item_name = _normalize_drive_key(item.get("item_name"))
    is_storage_context = bool(
        _STORAGE_HINT_RE.search(item.get("category") or "")
        or _STORAGE_HINT_RE.search(item.get("item_name") or "")
    )
    if norm_item_name and drive_matchers:
        # 1. Exact normalized match on item_name
        for key, _pattern, did in drive_matchers:
            if norm_item_name == key:
                linked_drive_id = did
                break
        # 2. Word-bounded substring match inside storage items
        if linked_drive_id is None and is_storage_context:
            for _key, pattern, did in drive_matchers:
                if pattern.search(norm_item_name):
                    linked_drive_id = did
                    break

    return linked_drive_id, linked_ssd_id


def import_equipment_bytes(
    *,
    db_path: str | os.PathLike[str] | None,
    filename: str,
    payload: bytes,
    actor_user_id: str,
    actor_email: str,
) -> dict[str, Any]:
    """Validate, parse, auto-link, and atomically replace equipment_items from an .xlsx payload."""
    clean_name = validate_xlsx_payload(filename, payload)
    sheets = parse_xlsx_sheets(payload)
    if not sheets:
        raise CatalogImportError("Workbook contains no readable worksheets", status_code=422)

    parsed_items: list[dict[str, Any]] = []
    parsed_sheets: list[str] = []
    skipped_sheets: list[str] = []

    for sheet_name, rows in sheets:
        if _should_skip_sheet(sheet_name):
            skipped_sheets.append(sheet_name)
            continue
        sheet_items = _parse_equipment_sheet(sheet_name, rows)
        parsed_sheets.append(sheet_name)
        parsed_items.extend(sheet_items)

    init_db(db_path)
    now = utc_now_iso()

    connection = connect(db_path)
    try:
        connection.execute("BEGIN IMMEDIATE")
        ssd_by_serial, drive_matchers = _build_storage_link_indexes(connection)

        connection.execute("DELETE FROM equipment_items")

        linked_drives = 0
        linked_ssds = 0
        dead_count = 0

        for item in parsed_items:
            linked_drive_id, linked_ssd_id = _match_storage_links(item, ssd_by_serial, drive_matchers)
            if linked_drive_id is not None:
                linked_drives += 1
            if linked_ssd_id is not None:
                linked_ssds += 1
            if item["is_dead_asset"]:
                dead_count += 1

            connection.execute(
                """
                INSERT INTO equipment_items (
                    sheet_name, location_group, category, item_name, usage_freq,
                    quantity, serial_number, warranty_expiry, dimensions, status,
                    issue, physical_location, last_verified_date, assigned_to,
                    verified_by, doc_link, po_number, invoice_number, comments,
                    is_dead_asset, linked_drive_id, linked_ssd_id, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item["sheet_name"],
                    item["location_group"],
                    item["category"],
                    item["item_name"],
                    item["usage_freq"],
                    item["quantity"],
                    item["serial_number"],
                    item["warranty_expiry"],
                    item["dimensions"],
                    item["status"],
                    item["issue"],
                    item["physical_location"],
                    item["last_verified_date"],
                    item["assigned_to"],
                    item["verified_by"],
                    item["doc_link"],
                    item["po_number"],
                    item["invoice_number"],
                    item["comments"],
                    item["is_dead_asset"],
                    linked_drive_id,
                    linked_ssd_id,
                    now,
                ),
            )

        record_audit(
            connection,
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            action="catalog.equipment.import",
            target_type="equipment_workbook",
            target_id=clean_name,
            details={
                "filename": clean_name,
                "item_count": len(parsed_items),
                "dead_count": dead_count,
                "linked_drives": linked_drives,
                "linked_ssds": linked_ssds,
                "parsed_sheets": len(parsed_sheets),
                "skipped_sheets": len(skipped_sheets),
            },
        )
        connection.commit()

        return {
            "filename": clean_name,
            "imported_by": actor_email,
            "imported_at": now,
            "item_count": len(parsed_items),
            "dead_count": dead_count,
            "linked_drives": linked_drives,
            "linked_ssds": linked_ssds,
            "parsed_sheets": parsed_sheets,
            "skipped_sheets": skipped_sheets,
            "skipped_sheets_count": len(skipped_sheets),
        }
    except sqlite3.Error as exc:
        if connection.in_transaction:
            connection.rollback()
        raise CatalogImportError(f"Database error while importing equipment: {exc}", status_code=500) from exc
    finally:
        connection.close()
