from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path

from app.core.engine_config import EngineSettings
from app.faces.config import FacesConfig
from app.faces.db import connect
from app.faces.scanner import (
    ScanSafetyError,
    _is_inside,
    _read_only_index,
    _verified_directory,
    source_root_id,
)


class PeopleSearchUnavailable(RuntimeError):
    pass


def faces_for_media(
    config: FacesConfig,
    *,
    root_id: str,
    relative_path: str,
    size: int,
    mtime_ns: int,
    include_confidence: bool = False,
) -> list[dict]:
    with connect(config) as connection:
        rows = connection.execute(
            "SELECT d.bbox,d.frame_ms,d.match_score,p.id,p.display_name FROM detections d "
            "JOIN media_files m ON m.id=d.media_id "
            "JOIN people p ON p.id=d.person_id "
            "WHERE m.root_id=? AND m.relative_path=? AND m.size=? AND m.mtime_ns=? "
            "AND m.status='done' AND d.status IN ('auto','confirmed') "
            "AND p.status='active' AND p.consent_state IN ('consented','lawful_basis') "
            "ORDER BY d.frame_ms,p.display_name COLLATE NOCASE",
            (root_id, relative_path, size, mtime_ns),
        ).fetchall()
    faces = []
    seen = set()
    for row in rows:
        try:
            bbox = json.loads(row["bbox"])
        except (TypeError, json.JSONDecodeError):
            continue
        if (
            not isinstance(bbox, list)
            or len(bbox) != 4
            or any(not isinstance(value, (int, float)) for value in bbox)
            or any(not 0 <= value <= 1 for value in bbox)
        ):
            continue
        item = (
            row["id"], row["display_name"], tuple(bbox), row["frame_ms"]
        )
        if item in seen:
            continue
        seen.add(item)
        entry = {
            "person_id": row["id"],
            "name": row["display_name"],
            "bbox": bbox,
            "frame_ms": row["frame_ms"],
        }
        if include_confidence and isinstance(row["match_score"], (int, float)):
            entry["confidence"] = round(max(0.0, min(1.0, float(row["match_score"]))) * 100, 1)
        faces.append(entry)
    return faces


def _validate_people(connection, person_ids: tuple[str, ...]) -> None:
    if not person_ids:
        return
    placeholders = ",".join("?" for _ in person_ids)
    rows = connection.execute(
        f"SELECT id FROM people WHERE id IN ({placeholders}) AND status='active' "
        "AND consent_state IN ('consented','lawful_basis')",
        person_ids,
    ).fetchall()
    if {row["id"] for row in rows} != set(person_ids):
        raise PeopleSearchUnavailable("One or more selected people are unavailable")


def search_appearances(
    config: FacesConfig,
    *,
    people_ids: tuple[str, ...],
    people_mode: str,
    exclude_people: tuple[str, ...],
    limit: int,
    offset: int = 0,
    candidate_keys: tuple[tuple[str, str, int, int], ...] | None = None,
    modified_from_ns: int | None = None,
    modified_before_ns: int | None = None,
) -> tuple[list[dict], int]:
    if people_mode not in {"all", "any"}:
        raise ValueError("people_mode must be all or any")
    selected_ids = tuple(dict.fromkeys(people_ids))
    excluded_ids = tuple(dict.fromkeys(exclude_people))
    filters = tuple(dict.fromkeys((*selected_ids, *excluded_ids)))
    with connect(config) as connection:
        _validate_people(connection, filters)
        if candidate_keys is None:
            rows, total = _search_rows(
                connection, selected_ids, excluded_ids, people_mode, limit, offset,
                modified_from_ns, modified_before_ns,
            )
        else:
            keys = tuple(dict.fromkeys(candidate_keys))
            matching: list[sqlite3.Row] = []
            for start in range(0, len(keys), 100):
                matching.extend(_search_candidate_rows(
                    connection,
                    selected_ids,
                    excluded_ids,
                    people_mode,
                    keys[start:start + 100],
                    modified_from_ns,
                    modified_before_ns,
                ))
            matching.sort(key=lambda row: (row["mtime_ns"], row["media_id"]), reverse=True)
            total = len(matching)
            rows = matching[offset:offset + limit]
        appearances = _add_people_labels(connection, rows, selected_ids, excluded_ids)
    return appearances, total


def _search_rows(
    connection, selected_ids, excluded_ids, people_mode, limit, offset,
    modified_from_ns, modified_before_ns,
):
    rows, total = _search_query(
        connection, selected_ids, excluded_ids, people_mode,
        limit=limit, offset=offset,
        modified_from_ns=modified_from_ns, modified_before_ns=modified_before_ns,
    )
    return rows, total


def _search_candidate_rows(
    connection, selected_ids, excluded_ids, people_mode, keys,
    modified_from_ns, modified_before_ns,
):
    if not keys:
        return []
    values = ",".join("(?,?,?,?)" for _ in keys)
    cte = (
        "WITH requested(root_id,relative_path,size,mtime_ns) AS (VALUES "
        f"{values}) "
    )
    params = tuple(value for key in keys for value in key)
    rows, _ = _search_query(
        connection,
        selected_ids,
        excluded_ids,
        people_mode,
        cte=cte,
        params=params,
        modified_from_ns=modified_from_ns,
        modified_before_ns=modified_before_ns,
    )
    return rows


def _search_query(
    connection,
    selected_ids,
    excluded_ids,
    people_mode,
    *,
    cte="",
    params=(),
    limit=None,
    offset=0,
    modified_from_ns=None,
    modified_before_ns=None,
):
    filters = tuple(dict.fromkeys((*selected_ids, *excluded_ids))) if selected_ids else ()
    where = [
        "m.status='done'",
        "d.status IN ('auto','confirmed')",
        "p.status='active'",
        "p.consent_state IN ('consented','lawful_basis')",
    ]
    query_params: list[object] = list(params)
    if cte:
        where.append(
            "EXISTS (SELECT 1 FROM requested r WHERE r.root_id=m.root_id "
            "AND r.relative_path=m.relative_path AND r.size=m.size AND r.mtime_ns=m.mtime_ns)"
        )
    if filters:
        where.append(f"d.person_id IN ({','.join('?' for _ in filters)})")
    if modified_from_ns is not None:
        where.append("m.mtime_ns>=?")
    if modified_before_ns is not None:
        where.append("m.mtime_ns<?")
    included = (
        f"COUNT(DISTINCT CASE WHEN d.person_id IN "
        f"({','.join('?' for _ in selected_ids)}) THEN d.person_id END)"
        if selected_ids else "0"
    )
    if selected_ids:
        query_params.extend(selected_ids)
    excluded = (
        f"MAX(CASE WHEN d.person_id IN ({','.join('?' for _ in excluded_ids)}) "
        "THEN 1 ELSE 0 END)"
        if excluded_ids else "0"
    )
    if excluded_ids:
        query_params.extend(excluded_ids)
    having = []
    if selected_ids:
        operator = "=" if people_mode == "all" else ">"
        threshold = len(selected_ids) if people_mode == "all" else 0
        having.append(f"included_count {operator} {threshold}")
    if excluded_ids:
        having.append("has_excluded=0")
    frame_person = (
        f"d.person_id IN ({','.join('?' for _ in selected_ids)})"
        if selected_ids else "1"
    )
    grouped = (
        f"SELECT m.id AS media_id,m.root_id,m.relative_path,m.size,m.mtime_ns,m.kind,"
        f"MIN(CASE WHEN {frame_person} THEN d.frame_ms END) AS frame_ms,"
        f"{included} AS included_count,{excluded} AS has_excluded,"
        "MAX(CASE WHEN d.status='confirmed' THEN 1 ELSE 0 END) AS confirmed "
        "FROM media_files m JOIN detections d ON d.media_id=m.id "
        "JOIN people p ON p.id=d.person_id "
        f"WHERE {' AND '.join(where)} "
        "GROUP BY m.id "
        f"{'HAVING ' + ' AND '.join(having) if having else ''}"
    )
    select = f"{cte}{grouped} ORDER BY m.mtime_ns DESC,m.id"
    query_params = list(params)
    if selected_ids:
        query_params.extend(selected_ids)
        query_params.extend(selected_ids)
    if excluded_ids:
        query_params.extend(excluded_ids)
    query_params.extend(filters)
    if modified_from_ns is not None:
        query_params.append(modified_from_ns)
    if modified_before_ns is not None:
        query_params.append(modified_before_ns)
    if limit is not None:
        select += " LIMIT ? OFFSET ?"
        query_params.extend((limit, offset))
    rows = connection.execute(select, query_params).fetchall()
    if limit is not None:
        count_query = f"{cte}SELECT COUNT(*) FROM ({grouped})"
        count_params = query_params[:-2]
        total = connection.execute(count_query, count_params).fetchone()[0]
    else:
        total = len(rows)
    return rows, total


def _add_people_labels(connection, rows, selected_ids, excluded_ids) -> list[dict]:
    if not rows:
        return []
    result = []
    selected_media = {row["media_id"] for row in rows}
    for row in rows:
        result.append({
            "media_id": row["media_id"],
            "root_id": row["root_id"],
            "relative_path": row["relative_path"],
            "size": row["size"],
            "mtime_ns": row["mtime_ns"],
            "kind": row["kind"],
            "frame_ms": row["frame_ms"],
            "match_band": "confirmed" if row["confirmed"] else "auto",
            "people": [],
        })
    media_ids = tuple(selected_media)
    for start in range(0, len(media_ids), 300):
        chunk = media_ids[start:start + 300]
        placeholders = ",".join("?" for _ in chunk)
        labelled = connection.execute(
            "SELECT d.media_id,p.id,p.display_name,d.frame_ms,d.status "
            "FROM detections d JOIN people p ON p.id=d.person_id "
            f"WHERE d.media_id IN ({placeholders}) AND d.status IN ('auto','confirmed') "
            "AND p.status='active' AND p.consent_state IN ('consented','lawful_basis') "
            "ORDER BY p.display_name COLLATE NOCASE",
            chunk,
        ).fetchall()
        by_media = {row["media_id"]: row for row in result}
        for label in labelled:
            if label["id"] in excluded_ids:
                continue
            names = by_media[label["media_id"]]["people"]
            if not any(person["id"] == label["id"] for person in names):
                names.append({"id": label["id"], "name": label["display_name"]})
    return result


def verified_search_roots(settings: EngineSettings) -> tuple[tuple[Path, str], ...]:
    roots = []
    for configured_root in settings.roots:
        root = _verified_directory(configured_root)
        roots.append((root, source_root_id(root)))
    if len({root for root, _ in roots}) != len(roots):
        raise ScanSafetyError("Configured source roots overlap or have an uncertain identity")
    return tuple(roots)


def candidate_key_from_hit(
    hit: dict,
    roots: tuple[tuple[Path, str], ...],
) -> tuple[str, str, int, int] | None:
    path_text = hit.get("path")
    if not isinstance(path_text, str):
        return None
    try:
        actual = Path(path_text).resolve(strict=True)
        metadata = actual.stat()
        if not actual.is_file():
            return None
        indexed_size = int(hit["size"])
        indexed_mtime = float(hit["modified"])
    except (KeyError, OSError, TypeError, ValueError):
        return None
    if (
        metadata.st_size != indexed_size
        or abs(metadata.st_mtime_ns - round(indexed_mtime * 1_000_000_000)) > 1_000_000
    ):
        return None
    matched = []
    for root, root_id in roots:
        if _is_inside(actual, root):
            matched.append((root, root_id))
    if len(matched) != 1:
        return None
    root, root_id = matched[0]
    return (
        root_id,
        actual.relative_to(root).as_posix(),
        metadata.st_size,
        metadata.st_mtime_ns,
    )


def attach_current_index_paths(
    settings: EngineSettings,
    appearances: list[dict],
) -> list[dict]:
    if not appearances:
        return []
    root_map = {}
    for configured_root in settings.roots:
        root = _verified_directory(configured_root)
        root_map[source_root_id(root)] = (Path(os.path.abspath(configured_root)), root)
    index = _read_only_index(settings.index_dir / "index.sqlite")
    verified = []
    try:
        for appearance in appearances:
            root_pair = root_map.get(appearance["root_id"])
            if root_pair is None:
                continue
            lexical_root, root = root_pair
            relative = Path(appearance["relative_path"])
            if relative.is_absolute() or any(part in {"", ".", ".."} for part in relative.parts):
                continue
            actual = root / relative
            current = root
            for part in relative.parts:
                current = current / part
                if current.is_symlink():
                    break
            else:
                try:
                    metadata = actual.stat()
                    if not actual.is_file() or (
                        metadata.st_size != appearance["size"]
                        or metadata.st_mtime_ns != appearance["mtime_ns"]
                    ):
                        continue
                except OSError:
                    continue
                index_paths = (
                    str(Path(os.path.abspath(lexical_root / relative))),
                    str(Path(os.path.abspath(root / relative))),
                )
                placeholders = ",".join("?" for _ in index_paths)
                indexed = index.execute(
                    "SELECT kind,size,mtime,inode,device FROM files "
                    f"WHERE state='done' AND path IN ({placeholders})",
                    index_paths,
                ).fetchall()
                if not any(
                    row["kind"] == appearance["kind"]
                    and int(row["size"]) == metadata.st_size
                    and int(row["inode"]) == metadata.st_ino
                    and abs(
                        metadata.st_mtime_ns
                        - round(float(row["mtime"]) * 1_000_000_000)
                    ) <= 1_000_000
                    for row in indexed
                ):
                    continue
                verified.append({**appearance, "path": actual})
    except sqlite3.Error as exc:
        raise ScanSafetyError("The DigUp index could not be read completely; search is paused") from exc
    finally:
        index.close()
    return verified
