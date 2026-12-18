"""Stdlib-only .xlsx workbook parser and transactional importer for IIHS Drive Catalog."""

from __future__ import annotations

import io
import json
import os
import re
import sqlite3
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from app.catalog.classifier import classify_folder
from app.catalog.db import connect, init_db, record_audit, utc_now_iso

MAX_COMPRESSED_BYTES = 25 * 1024 * 1024  # 25 MiB
MAX_DECOMPRESSED_BYTES = 100 * 1024 * 1024  # 100 MiB
XLSX_MAGIC = b"PK\x03\x04"

_MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"

_CELL_REF_RE = re.compile(r"^([A-Za-z]+)(\d+)$")
_SIZE_RE = re.compile(r"(-?\d+(?:\.\d+)?)\s*(tb|gb|mb|kb|b)?\b", re.IGNORECASE)
_CAMPUS_SHEET_RE = re.compile(r"^\s*F?C\d+(?:\b|[_\-\s]|$)", re.IGNORECASE)
_FORMULA_ERROR_TOKENS = ("#NAME?", "#DIV/0!", "#REF!", "#VALUE!", "#NUM!", "#N/A")
_UNSAFE_XML_RE = re.compile(rb"<!(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)


class CatalogImportError(ValueError):
    """Raised when an uploaded .xlsx workbook fails validation or parsing."""

    def __init__(self, message: str, *, status_code: int = 422) -> None:
        super().__init__(message)
        self.status_code = status_code


def sanitize_upload_filename(filename: str | None) -> str:
    raw = (filename or "").strip().replace("\\", "/")
    base = Path(raw).name if raw else ""
    if not base:
        raise CatalogImportError("A .xlsx filename is required", status_code=422)
    if not base.lower().endswith(".xlsx"):
        raise CatalogImportError("Only .xlsx Excel workbooks are supported", status_code=422)
    return base


def validate_xlsx_payload(filename: str | None, payload: bytes) -> str:
    clean_name = sanitize_upload_filename(filename)
    if not payload:
        raise CatalogImportError("Uploaded workbook is empty", status_code=422)
    if len(payload) > MAX_COMPRESSED_BYTES:
        raise CatalogImportError(
            "Workbook exceeds the 25 MiB compressed upload limit",
            status_code=413,
        )
    if not payload.startswith(XLSX_MAGIC):
        raise CatalogImportError(
            "Invalid .xlsx file signature (expected ZIP archive)",
            status_code=422,
        )
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            declared_total = sum(info.file_size for info in archive.infolist())
            if declared_total > MAX_DECOMPRESSED_BYTES:
                raise CatalogImportError(
                    "Workbook exceeds the 100 MiB decompressed XML safety limit",
                    status_code=413,
                )
            actual_total = 0
            for info in archive.infolist():
                with archive.open(info, "r") as member:
                    while True:
                        chunk = member.read(65536)
                        if not chunk:
                            break
                        actual_total += len(chunk)
                        if actual_total > MAX_DECOMPRESSED_BYTES:
                            raise CatalogImportError(
                                "Workbook exceeds the 100 MiB decompressed XML safety limit",
                                status_code=413,
                            )
    except CatalogImportError:
        raise
    except (zipfile.BadZipFile, zipfile.LargeZipFile, RuntimeError, OSError) as exc:
        raise CatalogImportError("Corrupted or unreadable .xlsx archive", status_code=422) from exc
    return clean_name


def _parse_xml_bytes(data: bytes) -> ET.Element:
    if _UNSAFE_XML_RE.search(data):
        raise CatalogImportError("Workbook XML contains disallowed DTD/entity declarations", status_code=422)
    try:
        return ET.fromstring(data)
    except ET.ParseError as exc:
        raise CatalogImportError("Workbook contains malformed XML", status_code=422) from exc


def _col_letters_to_index(letters: str) -> int:
    idx = 0
    for ch in letters.upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def _read_shared_strings(archive: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in archive.namelist():
        return []
    root = _parse_xml_bytes(archive.read("xl/sharedStrings.xml"))
    strings: list[str] = []
    for si in root.findall(f"{{{_MAIN_NS}}}si"):
        parts = [elem.text or "" for elem in si.iter(f"{{{_MAIN_NS}}}t")]
        strings.append("".join(parts))
    return strings


def _normalize_zip_target(target: str) -> str:
    cleaned = target.lstrip("/")
    if not cleaned.startswith("xl/"):
        cleaned = f"xl/{cleaned}"
    return os.path.normpath(cleaned).replace("\\", "/")


def _read_workbook_sheet_targets(archive: zipfile.ZipFile) -> list[tuple[str, str]]:
    names = set(archive.namelist())
    if "xl/workbook.xml" not in names or "xl/_rels/workbook.xml.rels" not in names:
        raise CatalogImportError("Missing workbook.xml or relationships in .xlsx", status_code=422)

    rels_root = _parse_xml_bytes(archive.read("xl/_rels/workbook.xml.rels"))
    rel_map: dict[str, str] = {}
    for rel in rels_root.findall(f"{{{_PKG_REL_NS}}}Relationship"):
        rel_id = rel.attrib.get("Id")
        target = rel.attrib.get("Target")
        if rel_id and target:
            rel_map[rel_id] = _normalize_zip_target(target)

    wb_root = _parse_xml_bytes(archive.read("xl/workbook.xml"))
    sheets: list[tuple[str, str]] = []
    sheets_el = wb_root.find(f"{{{_MAIN_NS}}}sheets")
    if sheets_el is None:
        return sheets
    for sheet in sheets_el.findall(f"{{{_MAIN_NS}}}sheet"):
        name = (sheet.attrib.get("name") or "").strip()
        rel_id = sheet.attrib.get(f"{{{_REL_NS}}}id") or ""
        target = rel_map.get(rel_id)
        if name and target and target in names:
            sheets.append((name, target))
    return sheets


def _parse_worksheet(xml_bytes: bytes, shared_strings: list[str]) -> dict[int, dict[int, str]]:
    root = _parse_xml_bytes(xml_bytes)
    sheet_data = root.find(f"{{{_MAIN_NS}}}sheetData")
    if sheet_data is None:
        return {}

    rows: dict[int, dict[int, str]] = {}
    for row_index_fallback, row_el in enumerate(sheet_data.findall(f"{{{_MAIN_NS}}}row"), start=1):
        row_num_raw = row_el.attrib.get("r")
        row_num = int(row_num_raw) if row_num_raw and row_num_raw.isdigit() else row_index_fallback
        row_cells: dict[int, str] = {}
        next_col = 0
        for cell_el in row_el.findall(f"{{{_MAIN_NS}}}c"):
            ref = cell_el.attrib.get("r", "")
            match = _CELL_REF_RE.match(ref)
            if match:
                col_idx = _col_letters_to_index(match.group(1))
            else:
                col_idx = next_col
            next_col = col_idx + 1

            cell_type = cell_el.attrib.get("t", "")
            value = ""
            if cell_type == "s":
                v_el = cell_el.find(f"{{{_MAIN_NS}}}v")
                if v_el is not None and v_el.text is not None:
                    try:
                        ss_idx = int(v_el.text.strip())
                        value = shared_strings[ss_idx] if 0 <= ss_idx < len(shared_strings) else ""
                    except ValueError:
                        value = ""
            elif cell_type == "inlineStr":
                is_el = cell_el.find(f"{{{_MAIN_NS}}}is")
                if is_el is not None:
                    value = "".join(t.text or "" for t in is_el.iter(f"{{{_MAIN_NS}}}t"))
            elif cell_type == "b":
                v_el = cell_el.find(f"{{{_MAIN_NS}}}v")
                if v_el is not None and v_el.text is not None:
                    value = "TRUE" if v_el.text.strip() == "1" else "FALSE"
            else:
                # Handles numeric, formula string result ("str"), and formula error ("e")
                v_el = cell_el.find(f"{{{_MAIN_NS}}}v")
                if v_el is not None and v_el.text is not None:
                    value = v_el.text.strip()
            if value != "":
                row_cells[col_idx] = value
        if row_cells:
            rows[row_num] = row_cells
    return rows


def parse_xlsx_sheets(payload: bytes) -> list[tuple[str, dict[int, dict[int, str]]]]:
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            shared_strings = _read_shared_strings(archive)
            targets = _read_workbook_sheet_targets(archive)
            parsed: list[tuple[str, dict[int, dict[int, str]]]] = []
            for sheet_name, target in targets:
                parsed.append((sheet_name, _parse_worksheet(archive.read(target), shared_strings)))
            return parsed
    except CatalogImportError:
        raise
    except (zipfile.BadZipFile, KeyError, OSError) as exc:
        raise CatalogImportError("Failed to read .xlsx workbook sheets", status_code=422) from exc


def _clean_text(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned if cleaned else None


def _is_formula_error(value: str | None) -> bool:
    if not value:
        return False
    upper = value.strip().upper()
    return any(tok in upper for tok in _FORMULA_ERROR_TOKENS)


def _parse_size_gb(raw: str | None, *, default_unit: str = "gb", small_means_tb: bool = False) -> float | None:
    if raw is None:
        return None
    text = raw.strip()
    if not text or _is_formula_error(text):
        return None
    match = _SIZE_RE.search(text.replace(",", ""))
    if not match:
        return None
    number = float(match.group(1))
    unit = (match.group(2) or "").lower()
    if not unit:
        if default_unit == "tb" or (small_means_tb and 0 < number <= 64):
            unit = "tb"
        else:
            unit = default_unit
    if unit == "tb":
        return round(number * 1000.0, 2)
    if unit == "gb":
        return round(number, 2)
    if unit == "mb":
        return round(number / 1000.0, 3)
    if unit == "kb":
        return round(number / 1_000_000.0, 6)
    if unit == "b":
        return round(number / 1_000_000_000.0, 6)
    return round(number, 2)


def _normalize_date(raw: str | None) -> str | None:
    text = _clean_text(raw)
    if not text or _is_formula_error(text):
        return None
    # Convert Excel serial dates (e.g. 45500 -> YYYY-MM-DD)
    try:
        serial = float(text)
        if 35000 <= serial <= 60000:
            dt = datetime(1899, 12, 30) + timedelta(days=int(serial))
            return dt.strftime("%Y-%m-%d")
    except ValueError:
        pass
    return text


def normalize_health(raw: str | None) -> str | None:
    text = _clean_text(raw)
    if not text or _is_formula_error(text):
        return None
    lower = text.lower()
    if lower in ("good", "healthy", "excellent"):
        return "Good"
    if lower in ("ok", "okay", "fair", "average", "warning"):
        return "OK"
    if lower in ("critical", "bad", "poor", "failing", "damaged"):
        return "Critical"
    if lower in ("dead", "failed", "corrupt", "corrupted", "unreadable"):
        return "Dead"
    return text


def detect_drive_anomalies(
    *,
    capacity_gb: float | None,
    utilised_gb: float | None,
    available_gb: float | None,
    utilisation_pct: float | None,
    health: str | None,
    formula_errors: list[str] | None = None,
) -> list[dict[str, str]]:
    anomalies: list[dict[str, str]] = []
    if formula_errors:
        unique_errors = sorted(set(formula_errors))
        anomalies.append(
            {
                "severity": "warning",
                "code": "formula_error",
                "message": f"Excel formula error(s) detected: {', '.join(unique_errors)}",
            }
        )

    overflow = (
        (capacity_gb is not None and utilised_gb is not None and utilised_gb > capacity_gb)
        or (available_gb is not None and available_gb < 0)
    )
    if overflow:
        anomalies.append(
            {
                "severity": "critical",
                "code": "capacity_overflow",
                "message": "Reported utilised space exceeds drive capacity or available space is negative",
            }
        )

    norm_health = normalize_health(health)
    if norm_health in ("Critical", "Dead"):
        anomalies.append(
            {
                "severity": "critical",
                "code": "drive_health_critical",
                "message": f"Drive health reported as {norm_health}",
            }
        )

    if (
        not overflow
        and capacity_gb is not None
        and capacity_gb > 0
        and (
            (utilisation_pct is not None and utilisation_pct >= 95.0)
            or (available_gb is not None and available_gb < 50.0)
        )
    ):
        anomalies.append(
            {
                "severity": "warning",
                "code": "near_full",
                "message": "Drive is nearly full (>=95% utilised or <50 GB remaining)",
            }
        )
    return anomalies


def _detect_category(sheet_name: str, section_hint: str | None = None) -> str:
    if _CAMPUS_SHEET_RE.match(sheet_name or ""):
        return "Campus"
    if section_hint and "campus" in section_hint.lower():
        return "Campus"
    return "Media Lab"


def _parse_overview_sheet(rows: dict[int, dict[int, str]]) -> dict[str, dict[str, Any]]:
    """Parse Overview sheet into a map keyed by lowercase sheet_name."""
    overview: dict[str, dict[str, Any]] = {}
    header_map: dict[str, int] = {}
    cap_header_is_tb = False
    section_hint = "Media Lab"

    for row_num in sorted(rows.keys()):
        cells = rows[row_num]
        non_empty = [v.strip() for v in cells.values() if v.strip()]
        if not non_empty:
            continue

        # Detect section banners such as "Campus Drives" or "Media Lab Drives"
        if len(non_empty) <= 2:
            joined = " ".join(non_empty).lower()
            if "campus" in joined and "drive" in joined or joined == "campus":
                section_hint = "Campus"
                continue
            if "media lab" in joined:
                section_hint = "Media Lab"
                continue

        # Detect header row
        lower_cells = {col: val.strip().lower() for col, val in cells.items()}
        header_hits = 0
        candidate_map: dict[str, int] = {}
        candidate_cap_tb = False
        for col, text in lower_cells.items():
            if any(k in text for k in ("drive name", "drive", "sheet", "hdd")) and "footage" not in text:
                if "drive" not in candidate_map:
                    candidate_map["drive"] = col
                    header_hits += 1
            elif "capacity" in text or "total size" in text:
                candidate_map["capacity"] = col
                candidate_cap_tb = "tb" in text
                header_hits += 1
            elif "utilised" in text or "utilized" in text or "used" in text:
                candidate_map["utilised"] = col
                header_hits += 1
            elif "available" in text or "free space" in text or text == "free":
                candidate_map["available"] = col
                header_hits += 1
            elif "health" in text:
                candidate_map["health"] = col
                header_hits += 1
            elif "format" in text or "file system" in text:
                candidate_map["format"] = col
                header_hits += 1
            elif "moved to nas" in text or text == "nas":
                candidate_map["moved_to_nas"] = col
                header_hits += 1
            elif "nas link" in text:
                candidate_map["nas_link"] = col
                header_hits += 1
            elif "freefilesync" in text or "ffs" in text:
                candidate_map["freefilesync_done"] = col
                header_hits += 1
            elif "updated by" in text:
                candidate_map["updated_by"] = col
                header_hits += 1
            elif "updated" in text and "date" in text:
                candidate_map["updated_date"] = col
                header_hits += 1
            elif "footage" in text or "content" in text:
                candidate_map["drive_footage"] = col
                header_hits += 1
            elif "comment" in text or "remark" in text or "note" in text:
                candidate_map["comments"] = col
                header_hits += 1
            elif "category" in text:
                candidate_map["category"] = col
                header_hits += 1

        if header_hits >= 3 and "drive" in candidate_map:
            header_map = candidate_map
            cap_header_is_tb = candidate_cap_tb
            continue

        if not header_map:
            continue

        drive_name = _clean_text(cells.get(header_map["drive"]))
        if not drive_name or drive_name.lower() in ("total", "grand total", "summary"):
            continue

        formula_errors = [v.strip() for v in cells.values() if _is_formula_error(v)]
        raw_category = _clean_text(cells.get(header_map["category"])) if "category" in header_map else None
        category = raw_category or _detect_category(drive_name, section_hint)

        overview[drive_name.lower()] = {
            "sheet_name": drive_name,
            "display_name": drive_name,
            "category": category,
            "capacity_gb": _parse_size_gb(
                cells.get(header_map["capacity"]) if "capacity" in header_map else None,
                default_unit="tb" if cap_header_is_tb else "gb",
                small_means_tb=True,
            ),
            "utilised_gb": _parse_size_gb(
                cells.get(header_map["utilised"]) if "utilised" in header_map else None,
                default_unit="gb",
            ),
            "available_gb": _parse_size_gb(
                cells.get(header_map["available"]) if "available" in header_map else None,
                default_unit="gb",
            ),
            "health": normalize_health(cells.get(header_map["health"]) if "health" in header_map else None),
            "format": _clean_text(cells.get(header_map["format"]) if "format" in header_map else None),
            "moved_to_nas": _clean_text(
                cells.get(header_map["moved_to_nas"]) if "moved_to_nas" in header_map else None
            ),
            "nas_link": _clean_text(cells.get(header_map["nas_link"]) if "nas_link" in header_map else None),
            "freefilesync_done": _clean_text(
                cells.get(header_map["freefilesync_done"]) if "freefilesync_done" in header_map else None
            ),
            "updated_by": _clean_text(cells.get(header_map["updated_by"]) if "updated_by" in header_map else None),
            "updated_date": _normalize_date(
                cells.get(header_map["updated_date"]) if "updated_date" in header_map else None
            ),
            "drive_footage": _clean_text(
                cells.get(header_map["drive_footage"]) if "drive_footage" in header_map else None
            ),
            "comments": _clean_text(cells.get(header_map["comments"]) if "comments" in header_map else None),
            "formula_errors": formula_errors,
        }
    return overview


def _extract_drive_header_metadata(rows: dict[int, dict[int, str]], max_meta_row: int) -> dict[str, Any]:
    meta: dict[str, Any] = {}
    sorted_meta_rows = [r for r in sorted(rows.keys()) if r <= max_meta_row]

    # Pass 1: horizontal header row -> value row directly underneath
    for row_num in sorted_meta_rows:
        cells = rows[row_num]
        next_row = rows.get(row_num + 1, {})
        for col, raw_val in cells.items():
            label = raw_val.strip().lower()
            below = next_row.get(col)
            right = cells.get(col + 1)
            # Prefer right-hand cell if it looks like a key-value pair (label ends with ":" or row below is empty)
            val = right if (label.endswith(":") and right is not None) else (below if below is not None else right)
            if val is None:
                continue
            clean_label = label.rstrip(":").strip()
            if "capacity" in clean_label and "capacity_gb" not in meta:
                parsed = _parse_size_gb(
                    val,
                    default_unit="tb" if "tb" in clean_label else "gb",
                    small_means_tb=True,
                )
                if parsed is not None:
                    meta["capacity_gb"] = parsed
            elif any(k in clean_label for k in ("utilised", "utilized", "used")) and "utilised_gb" not in meta:
                parsed = _parse_size_gb(val, default_unit="tb" if "tb" in clean_label else "gb")
                if parsed is not None:
                    meta["utilised_gb"] = parsed
            elif any(k in clean_label for k in ("available", "free")) and "available_gb" not in meta:
                parsed = _parse_size_gb(val, default_unit="tb" if "tb" in clean_label else "gb")
                if parsed is not None:
                    meta["available_gb"] = parsed
            elif "health" in clean_label and "health" not in meta:
                norm = normalize_health(val)
                if norm:
                    meta["health"] = norm
            elif ("format" in clean_label or "file system" in clean_label) and "format" not in meta:
                cleaned = _clean_text(val)
                if cleaned and not _is_formula_error(cleaned):
                    meta["format"] = cleaned
            elif "updated by" in clean_label and "updated_by" not in meta:
                cleaned = _clean_text(val)
                if cleaned and not _is_formula_error(cleaned):
                    meta["updated_by"] = cleaned
            elif ("updated date" in clean_label or clean_label == "date") and "updated_date" not in meta:
                cleaned = _normalize_date(val)
                if cleaned:
                    meta["updated_date"] = cleaned
            elif "moved to nas" in clean_label and "moved_to_nas" not in meta:
                cleaned = _clean_text(val)
                if cleaned:
                    meta["moved_to_nas"] = cleaned
            elif "freefilesync" in clean_label and "freefilesync_done" not in meta:
                cleaned = _clean_text(val)
                if cleaned:
                    meta["freefilesync_done"] = cleaned
            elif "footage" in clean_label and "drive_footage" not in meta:
                cleaned = _clean_text(val)
                if cleaned:
                    meta["drive_footage"] = cleaned
            elif "comment" in clean_label and "comments" not in meta:
                cleaned = _clean_text(val)
                if cleaned:
                    meta["comments"] = cleaned
    return meta


def _parse_drive_sheet(
    sheet_name: str,
    rows: dict[int, dict[int, str]],
    overview_entry: dict[str, Any] | None,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    formula_errors: list[str] = list(overview_entry.get("formula_errors", [])) if overview_entry else []
    for cells in rows.values():
        for val in cells.values():
            if _is_formula_error(val):
                formula_errors.append(val.strip())

    # Locate folder table header row (usually row 4 or 5)
    folder_header_row: int | None = None
    folder_cols: dict[str, int] = {}
    for row_num in sorted(rows.keys()):
        if row_num > 10:
            break
        cells = rows[row_num]
        candidate: dict[str, int] = {}
        for col, val in cells.items():
            text = val.strip().lower()
            if any(k in text for k in ("folder", "directory", "project folder")):
                candidate["folder_name"] = col
            elif "post" in text and "size" in text or "after" in text:
                candidate["size_post_gb"] = col
            elif ("pre" in text and "size" in text) or "before" in text or text in ("size", "size (gb)", "size gb"):
                if "size_pre_gb" not in candidate:
                    candidate["size_pre_gb"] = col
            elif "cleanup" in text or "clean" in text:
                candidate["cleanup_status"] = col
            elif "nas" in text or "ingest" in text:
                candidate["nas_ingest_status"] = col
            elif "updated by" in text:
                candidate["updated_by"] = col
            elif "note" in text or "comment" in text or "remark" in text:
                candidate["notes"] = col
        if "folder_name" in candidate:
            folder_header_row = row_num
            folder_cols = candidate
            break

    max_meta_row = (folder_header_row - 1) if folder_header_row is not None else 4
    sheet_meta = _extract_drive_header_metadata(rows, max_meta_row=max_meta_row)

    base = dict(overview_entry) if overview_entry else {}
    capacity_gb = sheet_meta.get("capacity_gb") if sheet_meta.get("capacity_gb") is not None else base.get("capacity_gb")
    utilised_gb = sheet_meta.get("utilised_gb") if sheet_meta.get("utilised_gb") is not None else base.get("utilised_gb")
    available_gb = (
        sheet_meta.get("available_gb") if sheet_meta.get("available_gb") is not None else base.get("available_gb")
    )

    if capacity_gb is not None and capacity_gb > 0:
        if utilised_gb is None and available_gb is not None:
            utilised_gb = round(capacity_gb - available_gb, 2)
        elif available_gb is None and utilised_gb is not None:
            available_gb = round(capacity_gb - utilised_gb, 2)
        utilisation_pct = round((utilised_gb / capacity_gb) * 100.0, 2) if utilised_gb is not None else None
    else:
        utilisation_pct = None

    health = sheet_meta.get("health") or base.get("health")
    display_name = base.get("display_name") or sheet_name
    drive_footage = sheet_meta.get("drive_footage") or base.get("drive_footage")

    anomalies = detect_drive_anomalies(
        capacity_gb=capacity_gb,
        utilised_gb=utilised_gb,
        available_gb=available_gb,
        utilisation_pct=utilisation_pct,
        health=health,
        formula_errors=formula_errors,
    )

    drive_record: dict[str, Any] = {
        "sheet_name": sheet_name,
        "display_name": display_name,
        "category": base.get("category") or _detect_category(sheet_name),
        "capacity_gb": capacity_gb,
        "utilised_gb": utilised_gb,
        "available_gb": available_gb,
        "utilisation_pct": utilisation_pct,
        "health": health,
        "format": sheet_meta.get("format") or base.get("format"),
        "moved_to_nas": sheet_meta.get("moved_to_nas") or base.get("moved_to_nas"),
        "nas_link": base.get("nas_link"),
        "freefilesync_done": sheet_meta.get("freefilesync_done") or base.get("freefilesync_done"),
        "updated_by": sheet_meta.get("updated_by") or base.get("updated_by"),
        "updated_date": sheet_meta.get("updated_date") or base.get("updated_date"),
        "drive_footage": drive_footage,
        "comments": sheet_meta.get("comments") or base.get("comments"),
        "anomalies": anomalies,
    }

    # Parse folder rows starting after folder_header_row (or row 5 by default)
    start_row = (folder_header_row + 1) if folder_header_row is not None else 5
    if not folder_cols:
        folder_cols = {
            "folder_name": 0,
            "size_pre_gb": 1,
            "size_post_gb": 2,
            "cleanup_status": 3,
            "nas_ingest_status": 4,
            "updated_by": 5,
            "notes": 6,
        }

    folders: list[dict[str, Any]] = []
    for row_num in sorted(rows.keys()):
        if row_num < start_row:
            continue
        cells = rows[row_num]
        folder_name = _clean_text(cells.get(folder_cols["folder_name"]))
        if not folder_name or folder_name.lower() in ("total", "grand total", "sum"):
            continue
        size_pre = _parse_size_gb(
            cells.get(folder_cols["size_pre_gb"]) if "size_pre_gb" in folder_cols else None,
            default_unit="gb",
        )
        size_post = _parse_size_gb(
            cells.get(folder_cols["size_post_gb"]) if "size_post_gb" in folder_cols else None,
            default_unit="gb",
        )
        effective_size = size_post if size_post is not None else size_pre
        classified = classify_folder(
            folder_name,
            drive_name=display_name,
            drive_footage=drive_footage or "",
        )
        folders.append(
            {
                "folder_name": folder_name,
                "size_pre_gb": size_pre,
                "size_post_gb": size_post,
                "effective_size_gb": effective_size,
                "cleanup_status": _clean_text(
                    cells.get(folder_cols["cleanup_status"]) if "cleanup_status" in folder_cols else None
                ),
                "nas_ingest_status": _clean_text(
                    cells.get(folder_cols["nas_ingest_status"]) if "nas_ingest_status" in folder_cols else None
                ),
                "updated_by": _clean_text(
                    cells.get(folder_cols["updated_by"]) if "updated_by" in folder_cols else None
                ),
                "notes": _clean_text(cells.get(folder_cols["notes"]) if "notes" in folder_cols else None),
                "project_slug": classified["project_slug"],
                "project_name": classified["project_name"],
                "parsed_year": classified["parsed_year"],
                "parsed_month": classified["parsed_month"],
                "parsed_city": classified["parsed_city"],
            }
        )
    return drive_record, folders


def _parse_ssd_sheet(rows: dict[int, dict[int, str]]) -> list[dict[str, Any]]:
    header_map: dict[str, int] = {}
    ssds: list[dict[str, Any]] = []

    for row_num in sorted(rows.keys()):
        cells = rows[row_num]
        if not header_map:
            candidate: dict[str, int] = {}
            for col, val in cells.items():
                text = val.strip().lower()
                if text in ("item id", "id", "sl no", "sl. no.", "serial", "asset id") or "item id" in text:
                    candidate["item_id"] = col
                elif any(k in text for k in ("item name", "ssd", "device", "model", "name")):
                    if "item_name" not in candidate:
                        candidate["item_name"] = col
                elif "size" in text or "capacity" in text:
                    candidate["size_label"] = col
                elif "assigned" in text or "custodian" in text or "holder" in text or "person" in text:
                    candidate["assigned_to"] = col
                elif "status" in text:
                    candidate["status"] = col
                elif "backup" in text:
                    candidate["backup_on_hdd"] = col
                elif "available" in text or "free" in text:
                    candidate["available_storage"] = col
                elif "note" in text or "remark" in text or "comment" in text:
                    candidate["notes"] = col
            if len(candidate) >= 2 and ("item_name" in candidate or "item_id" in candidate):
                header_map = candidate
                continue
            continue

        item_name = _clean_text(cells.get(header_map["item_name"])) if "item_name" in header_map else None
        item_id = _clean_text(cells.get(header_map["item_id"])) if "item_id" in header_map else None
        if not item_name and not item_id:
            continue
        ssds.append(
            {
                "item_id": item_id,
                "item_name": item_name or item_id or "Unnamed SSD",
                "size_label": _clean_text(cells.get(header_map["size_label"])) if "size_label" in header_map else None,
                "assigned_to": (
                    _clean_text(cells.get(header_map["assigned_to"])) if "assigned_to" in header_map else None
                ),
                "status": _clean_text(cells.get(header_map["status"])) if "status" in header_map else None,
                "backup_on_hdd": (
                    _clean_text(cells.get(header_map["backup_on_hdd"])) if "backup_on_hdd" in header_map else None
                ),
                "notes": _clean_text(cells.get(header_map["notes"])) if "notes" in header_map else None,
                "available_storage": (
                    _clean_text(cells.get(header_map["available_storage"]))
                    if "available_storage" in header_map
                    else None
                ),
            }
        )
    return ssds


def import_workbook_bytes(
    *,
    db_path: str | os.PathLike[str] | None,
    filename: str,
    payload: bytes,
    actor_user_id: str,
    actor_email: str,
) -> tuple[dict[str, Any], int]:
    """Validate, parse, and atomically replace catalog rows from an .xlsx payload."""
    clean_name = validate_xlsx_payload(filename, payload)
    sheets = parse_xlsx_sheets(payload)
    if not sheets:
        raise CatalogImportError("Workbook contains no readable worksheets", status_code=422)

    overview_map: dict[str, dict[str, Any]] = {}
    ssd_records: list[dict[str, Any]] = []
    drive_sheets: list[tuple[str, dict[int, dict[int, str]]]] = []

    for sheet_name, rows in sheets:
        lower_name = sheet_name.strip().lower()
        if lower_name == "overview":
            overview_map = _parse_overview_sheet(rows)
        elif "ssd" in lower_name:
            ssd_records.extend(_parse_ssd_sheet(rows))
        else:
            drive_sheets.append((sheet_name, rows))

    drives_to_insert: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
    seen_sheets: set[str] = set()
    for sheet_name, rows in drive_sheets:
        key = sheet_name.strip().lower()
        seen_sheets.add(key)
        drive_record, folders = _parse_drive_sheet(sheet_name, rows, overview_map.get(key))
        drives_to_insert.append((drive_record, folders))

    # Also include any drives listed only on Overview without a dedicated worksheet
    for key, ov_entry in overview_map.items():
        if key not in seen_sheets:
            drive_record, folders = _parse_drive_sheet(ov_entry["sheet_name"], {}, ov_entry)
            drives_to_insert.append((drive_record, folders))

    init_db(db_path)
    now = utc_now_iso()
    total_folders = sum(len(folders) for _, folders in drives_to_insert)
    total_anomalies = sum(len(drive["anomalies"]) for drive, _ in drives_to_insert)

    connection = connect(db_path)
    try:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute("DELETE FROM drive_folders")
        connection.execute("DELETE FROM drives")
        connection.execute("DELETE FROM ssd_allocations")

        for drive, folders in drives_to_insert:
            cursor = connection.execute(
                """
                INSERT INTO drives (
                    sheet_name, display_name, category, capacity_gb, utilised_gb, available_gb,
                    utilisation_pct, health, format, moved_to_nas, nas_link, freefilesync_done,
                    updated_by, updated_date, drive_footage, comments, anomalies_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    drive["sheet_name"],
                    drive["display_name"],
                    drive["category"],
                    drive["capacity_gb"],
                    drive["utilised_gb"],
                    drive["available_gb"],
                    drive["utilisation_pct"],
                    drive["health"],
                    drive["format"],
                    drive["moved_to_nas"],
                    drive["nas_link"],
                    drive["freefilesync_done"],
                    drive["updated_by"],
                    drive["updated_date"],
                    drive["drive_footage"],
                    drive["comments"],
                    json.dumps(drive["anomalies"]),
                    now,
                ),
            )
            drive_id = int(cursor.lastrowid)
            for folder in folders:
                connection.execute(
                    """
                    INSERT INTO drive_folders (
                        drive_id, folder_name, size_pre_gb, size_post_gb, effective_size_gb,
                        cleanup_status, nas_ingest_status, updated_by, notes,
                        project_slug, project_name, parsed_year, parsed_month, parsed_city, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        drive_id,
                        folder["folder_name"],
                        folder["size_pre_gb"],
                        folder["size_post_gb"],
                        folder["effective_size_gb"],
                        folder["cleanup_status"],
                        folder["nas_ingest_status"],
                        folder["updated_by"],
                        folder["notes"],
                        folder["project_slug"],
                        folder["project_name"],
                        folder["parsed_year"],
                        folder["parsed_month"],
                        folder["parsed_city"],
                        now,
                    ),
                )

        for ssd in ssd_records:
            connection.execute(
                """
                INSERT INTO ssd_allocations (
                    item_id, item_name, size_label, assigned_to, status,
                    backup_on_hdd, notes, available_storage, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ssd["item_id"],
                    ssd["item_name"],
                    ssd["size_label"],
                    ssd["assigned_to"],
                    ssd["status"],
                    ssd["backup_on_hdd"],
                    ssd["notes"],
                    ssd["available_storage"],
                    now,
                ),
            )

        import_cursor = connection.execute(
            """
            INSERT INTO catalog_imports (
                filename, imported_by, imported_at, drive_count, folder_count, ssd_count, anomaly_count
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                clean_name,
                actor_email,
                now,
                len(drives_to_insert),
                total_folders,
                len(ssd_records),
                total_anomalies,
            ),
        )
        import_id = int(import_cursor.lastrowid)
        record_audit(
            connection,
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            action="catalog.import",
            target_type="workbook",
            target_id=import_id,
            details={
                "filename": clean_name,
                "drive_count": len(drives_to_insert),
                "folder_count": total_folders,
                "ssd_count": len(ssd_records),
                "anomaly_count": total_anomalies,
            },
        )
        connection.commit()

        import_record = {
            "id": import_id,
            "filename": clean_name,
            "imported_by": actor_email,
            "imported_at": now,
            "drive_count": len(drives_to_insert),
            "folder_count": total_folders,
            "ssd_count": len(ssd_records),
            "anomaly_count": total_anomalies,
        }
        return import_record, total_anomalies
    except sqlite3.Error as exc:
        if connection.in_transaction:
            connection.rollback()
        raise CatalogImportError(f"Database error while importing catalog: {exc}", status_code=500) from exc
    finally:
        connection.close()
