from __future__ import annotations

import asyncio
import hashlib
import io
import ipaddress
import json
import mimetypes
import os
import re
import shutil
import stat
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime, time, timedelta, timezone
from collections import Counter
from contextlib import closing
from urllib.parse import quote
from pathlib import Path, PurePosixPath
from threading import BoundedSemaphore
from typing import BinaryIO

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse

from app.auth.authorization import AuthenticatedSession, current_session, require_csrf, require_roles
from app.auth.action_audit import audit_action
from app.auth.local import check_rate_limit
from app.faces.scanner import ScanSafetyError, source_root_id
from app.faces.search import (
    PeopleSearchUnavailable,
    attach_current_index_paths,
    candidate_key_from_hit,
    faces_for_media,
    search_appearances,
    verified_search_roots,
)
from app.services.image_metadata import (
    MetadataExtractionFailed,
    MetadataToolUnavailable,
    image_metadata,
)
from app.catalog.db import catalog_db_path
from app.engine.supervisor import (
    DigUpConflict,
    DigUpTimeout,
    DigUpUnavailable,
    MediaForbidden,
    MediaNotFound,
    MediaUnsupported,
)
from app.schemas.archive import (
    ArchiveListing, ArchiveSource, ArchiveFolder, ArchiveItem, BackfillRequest, CurrentChecksum, DigUpKind, EnginePrewarmResponse, EngineReloadResponse, IndexingStatus,
    PhotographyMetadata, SearchRequest, SearchResponse, SimilarSearchResponse,
)
from app.services.semantic_search import (
    ProjectScope,
    build_project_query,
    extract_file_semantic_terms,
    filter_hits_for_project,
    resolve_project_scope,
)

router = APIRouter(prefix="/api")
_checksum_slots = BoundedSemaphore(2)


def _adapter(request: Request):
    return request.app.state.digup


def _authorized_media(request: Request, handle: str, session: AuthenticatedSession):
    reference = _adapter(request).media(handle, session_id=session.session_id)
    if reference.code and session.role not in ("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"):
        raise HTTPException(status_code=403, detail="You are not allowed to access code")
    return reference


@router.get("/health")
def health(request: Request, _session: AuthenticatedSession = Depends(current_session)):
    return _adapter(request).health()


@router.get("/engine/status")
async def engine_status(request: Request,
                        _session: AuthenticatedSession = Depends(current_session)):
    try:
        return await _adapter(request).status()
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post("/engine/prewarm", response_model=EnginePrewarmResponse)
async def engine_prewarm(
    request: Request,
    session: AuthenticatedSession = Depends(require_roles("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR")),
    _csrf: None = Depends(require_csrf),
):
    try:
        result = await _adapter(request).prewarm()
        audit_action(request, session, "archive.engine_prewarm")
        return result
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=503, detail="DigUp could not prewarm search") from exc


@router.post("/engine/reload", response_model=EngineReloadResponse)
async def engine_reload(
    request: Request,
    session: AuthenticatedSession = Depends(require_roles("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR")),
    _csrf: None = Depends(require_csrf),
):
    try:
        result = await _adapter(request).reload_search()
        audit_action(request, session, "archive.engine_reload")
        return result
    except DigUpConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=503, detail="DigUp could not reload search") from exc


def _resolve_catalog_db_path(request: Request) -> Path:
    app_catalog_db = getattr(request.app.state, "catalog_db_path", None)
    if app_catalog_db:
        return catalog_db_path(app_catalog_db)
    env_path = os.getenv("IIHS_CATALOG_DB", "").strip()
    if env_path:
        return catalog_db_path(env_path)
    auth_db_path = getattr(request.app.state, "db_path", None)
    if auth_db_path:
        return Path(auth_db_path).with_name("catalog.sqlite")
    return catalog_db_path()


def _apply_project_filter_to_response(response: dict, scope: ProjectScope, limit: int) -> dict:
    hits = response.get("hits", [])
    filtered = filter_hits_for_project(hits, scope.project_name, scope.folder_names)[:limit]
    strong_orig = response.get("strong", 0)
    strong_ids = {hit.get("id") for hit in hits[:strong_orig] if isinstance(hit, dict)}
    response["hits"] = filtered
    response["total"] = len(filtered)
    response["strong"] = sum(1 for hit in filtered if isinstance(hit, dict) and hit.get("id") in strong_ids)
    return response


async def _project_search(
    body: SearchRequest,
    project_scope: ProjectScope,
    request: Request,
    session: AuthenticatedSession,
) -> dict:
    adapter = _adapter(request)
    effective_query = (
        body.query.strip()
        if body.query.strip()
        else build_project_query(project_scope.project_name, project_scope.folder_names)
    )
    candidate_limit = min(100, max(body.limit * 4, 60))
    try:
        raw = await adapter.search_candidates(
            effective_query,
            body.kinds,
            "hybrid",
            candidate_limit,
            session_id=session.session_id,
            code=False,
            prefix_last=body.prefix_last,
        )
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="DigUp could not process this search") from exc

    raw_hits = raw.get("hits", [])
    modified_from_ns, modified_before_ns = _modified_bounds(body)
    modified_from_s = modified_from_ns / 1_000_000_000 if modified_from_ns is not None else None
    modified_before_s = modified_before_ns / 1_000_000_000 if modified_before_ns is not None else None

    indexed_candidates: list[dict] = []
    orig_index_by_id: dict[int, int] = {}
    for orig_idx, raw_hit in enumerate(raw_hits):
        if modified_from_s is not None or modified_before_s is not None:
            mod_val = raw_hit.get("modified")
            if not isinstance(mod_val, (int, float)) or isinstance(mod_val, bool):
                continue
            if modified_from_s is not None and mod_val < modified_from_s:
                continue
            if modified_before_s is not None and mod_val >= modified_before_s:
                continue
        orig_index_by_id[id(raw_hit)] = orig_idx
        indexed_candidates.append(raw_hit)

    matched_raw = filter_hits_for_project(
        indexed_candidates,
        project_scope.project_name,
        project_scope.folder_names,
        roots=adapter.settings.roots,
    )
    registered = await asyncio.to_thread(
        adapter.register_hits,
        matched_raw,
        session.session_id,
        session_secret=session.session_secret or session.session_id,
        code=False,
    )
    hits = []
    strong = 0
    raw_strong = raw.get("strong", 0)
    for raw_hit, safe in zip(matched_raw, registered):
        if safe is None:
            continue
        hits.append(safe)
        if orig_index_by_id.get(id(raw_hit), raw_strong) < raw_strong:
            strong += 1
        if len(hits) >= body.limit:
            break

    return {
        "query": body.query or project_scope.project_name,
        "mode": "hybrid",
        "meaning": raw.get("meaning", False),
        "strong": strong,
        "timings_ms": raw.get("ms", {}),
        "warning": raw.get("warning"),
        "total": len(hits),
        "hits": hits,
    }


@router.post(
    "/search",
    response_model=SearchResponse,
    response_model_exclude_unset=True,
)
async def search(body: SearchRequest, request: Request,
                 session: AuthenticatedSession = Depends(current_session)):
    if body.scope == "code" and session.role not in ("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"):
        raise HTTPException(status_code=403, detail="You are not allowed to search code")
    if body.scope == "code" and body.kinds:
        raise HTTPException(status_code=422, detail="File kind filters are not supported for code search")
    project_scope: ProjectScope | None = None
    if body.project_slug:
        if body.scope != "archive":
            raise HTTPException(status_code=422, detail="Project filters are only available for archive search")
        project_scope = await asyncio.to_thread(
            resolve_project_scope,
            _resolve_catalog_db_path(request),
            body.project_slug,
        )
        if project_scope is None:
            raise HTTPException(status_code=404, detail="Project not found in archive catalog")
    if body.natural_people:
        if body.scope != "archive":
            raise HTTPException(status_code=422, detail="Hybrid + People search is only available for archive search")
        if session.role not in ("SUPER_ADMIN", "ADMIN", "REVIEWER"):
            raise HTTPException(status_code=403, detail="You are not allowed to search by person")
        face_service = getattr(request.app.state, "faces", None)
        if face_service is not None:
            try:
                if await asyncio.to_thread(face_service.is_enabled):
                    from app.faces.query_parser import parse_hybrid_people_query

                    people_options = await asyncio.to_thread(face_service.list_search_people)
                    parsed = parse_hybrid_people_query(body.query, people_options)
                    merged_people = list(dict.fromkeys([
                        *body.people,
                        *(pid for pid in parsed.people_ids if pid not in body.exclude_people),
                    ]))[:10]
                    if merged_people or body.exclude_people:
                        resolved_body = body.model_copy(
                            update={"mode": "hybrid", "query": parsed.scene_query, "people": merged_people, "natural_people": False}
                        )
                        result = await _person_search(resolved_body, request, session)
                        if project_scope is not None:
                            return _apply_project_filter_to_response(result, project_scope, body.limit)
                        return result
            except sqlite3.Error:
                fallback_body = body.model_copy(update={"mode": "hybrid", "natural_people": False})
                if project_scope is not None:
                    result = await _project_search(fallback_body, project_scope, request, session)
                    prev = result.get("warning")
                    notice = "People filtering is unavailable; showing text-only results."
                    result["warning"] = f"{prev}; {notice}" if prev else notice
                    return result
                return await _text_search_without_people(
                    fallback_body,
                    _adapter(request),
                    session,
                    "People filtering is unavailable; showing text-only results.",
                )
        body = body.model_copy(update={"mode": "hybrid", "natural_people": False})
    if body.people or body.exclude_people:
        if body.scope != "archive":
            raise HTTPException(status_code=422, detail="Person filters are only available for archive search")
        if session.role not in ("SUPER_ADMIN", "ADMIN", "REVIEWER"):
            raise HTTPException(status_code=403, detail="You are not allowed to search by person")
        if project_scope is not None:
            widened = body.model_copy(update={"limit": min(100, max(body.limit * 4, 60))})
            result = await _person_search(widened, request, session)
            return _apply_project_filter_to_response(result, project_scope, body.limit)
        return await _person_search(body, request, session)
    if project_scope is not None:
        return await _project_search(body, project_scope, request, session)
    try:
        return await _adapter(request).search(body.query.strip(), body.kinds, body.mode, body.limit,
                                              session_id=session.session_id,
                                              session_secret=session.session_secret or session.session_id,
                                              code=body.scope == "code",
                                              prefix_last=body.prefix_last)
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="DigUp could not process this search") from exc


async def _person_search(body: SearchRequest, request: Request, session: AuthenticatedSession) -> dict:
    audit_action(request, session, "faces.person_search")
    if not check_rate_limit(
        request.state.auth_db,
        "faces_person_search_v2",
        session.session_id,
        limit=120,
        window_seconds=60,
    ):
        raise HTTPException(status_code=429, detail="Too many person searches; try again later")

    adapter = _adapter(request)
    face_service = getattr(request.app.state, "faces", None)
    if face_service is None:
        return await _text_search_without_people(
            body, adapter, session, "People filtering is unavailable; showing text-only results."
        )
    try:
        if not await asyncio.to_thread(face_service.is_enabled):
            return await _text_search_without_people(
                body, adapter, session, "People matching is disabled; showing text-only results."
            )
        await asyncio.to_thread(
            face_service.audit_person_search,
            actor_user_id=session.user_id,
            request_id=getattr(request.state, "request_id", None),
            people_ids=body.people,
            people_mode=body.people_mode,
            exclude_people=body.exclude_people,
        )
        if not body.query:
            return await asyncio.to_thread(_person_gallery, body, adapter, face_service, session)
        return await _text_person_search(body, adapter, face_service, session)
    except PeopleSearchUnavailable as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (ScanSafetyError, OSError, sqlite3.Error) as exc:
        fallback = await _text_search_without_people(
            body, adapter, session,
            "People filtering is unavailable; showing text-only results."
            if body.query else "People results are unavailable.",
        )
        return fallback


def _modified_bounds(body: SearchRequest) -> tuple[int | None, int | None]:
    modified_from_ns = (
        int(datetime.combine(body.modified_from, time.min, timezone.utc).timestamp() * 1_000_000_000)
        if body.modified_from else None
    )
    modified_before_ns = (
        int(datetime.combine(body.modified_to + timedelta(days=1), time.min, timezone.utc).timestamp() * 1_000_000_000)
        if body.modified_to else None
    )
    return modified_from_ns, modified_before_ns


async def _text_search_without_people(
    body: SearchRequest,
    adapter,
    session: AuthenticatedSession,
    notice: str,
) -> dict:
    if not body.query:
        return {
            "query": "",
            "mode": body.mode,
            "meaning": False,
            "strong": 0,
            "timings_ms": {},
            "warning": notice,
            "total": 0,
            "hits": [],
        }
    try:
        response = await adapter.search(
            body.query, body.kinds, body.mode, body.limit,
            session_id=session.session_id,
            session_secret=session.session_secret or session.session_id,
            prefix_last=body.prefix_last,
        )
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="DigUp could not process this search") from exc
    previous_warning = response.get("warning")
    response["warning"] = f"{previous_warning}; {notice}" if previous_warning else notice
    return response


async def _text_person_search(
    body: SearchRequest,
    adapter,
    face_service,
    session: AuthenticatedSession,
) -> dict:
    try:
        roots = await asyncio.to_thread(verified_search_roots, adapter.settings)
        modified_from_ns, modified_before_ns = _modified_bounds(body)
        for search_limit in (120, 500, 2000):
            raw = await adapter.search_candidates(
                body.query, body.kinds, body.mode, search_limit,
                session_id=session.session_id, prefix_last=body.prefix_last,
            )
            hit_keys = await asyncio.to_thread(
                lambda hits=raw.get("hits", []): [
                    candidate_key_from_hit(hit, roots) for hit in hits
                ]
            )
            appearances, total = await asyncio.to_thread(
                search_appearances,
                face_service.config,
                people_ids=tuple(body.people),
                people_mode=body.people_mode,
                exclude_people=tuple(body.exclude_people),
                limit=2000,
                candidate_keys=tuple(key for key in hit_keys if key is not None),
                modified_from_ns=modified_from_ns,
                modified_before_ns=modified_before_ns,
            )
            by_key = {
                (item["root_id"], item["relative_path"], item["size"], item["mtime_ns"]): item
                for item in appearances
            }
            matched_entries: list[tuple[int, dict, dict]] = []
            for index, (raw_hit, key) in enumerate(zip(raw.get("hits", []), hit_keys)):
                if key is None:
                    continue
                appearance = by_key.get(key)
                if appearance is None:
                    continue
                matched_entries.append((index, raw_hit, appearance))
                if len(matched_entries) >= body.limit:
                    break
            registered = await asyncio.to_thread(
                adapter.register_hits,
                [entry[1] for entry in matched_entries],
                session.session_id,
                session_secret=session.session_secret or session.session_id,
            )
            hits = []
            strong = 0
            facets: Counter[tuple[str, str]] = Counter()
            for (index, _raw_hit, appearance), safe in zip(matched_entries, registered):
                if safe is None:
                    continue
                safe["people"] = appearance["people"]
                safe["match_band"] = appearance["match_band"]
                safe["frame_ms"] = appearance["frame_ms"]
                hits.append(safe)
                if index < raw.get("strong", 0):
                    strong += 1
                for person in appearance["people"]:
                    facets[(person["id"], person["name"])] += 1
                if len(hits) >= body.limit:
                    break
            response_total = total
            warning_text = raw.get("warning")
            if len(hits) < body.limit and search_limit == 2000 and body.people:
                seen_keys = {
                    (entry[2]["root_id"], entry[2]["relative_path"], entry[2]["size"], entry[2]["mtime_ns"])
                    for entry in matched_entries
                }
                all_appearances, all_total = await asyncio.to_thread(
                    search_appearances,
                    face_service.config,
                    people_ids=tuple(body.people),
                    people_mode=body.people_mode,
                    exclude_people=tuple(body.exclude_people),
                    limit=max(body.limit * 4, 200),
                    offset=0,
                    modified_from_ns=modified_from_ns,
                    modified_before_ns=modified_before_ns,
                )
                kind_set = set(body.kinds) if body.kinds else None
                remaining = [
                    item for item in all_appearances
                    if (item["root_id"], item["relative_path"], item["size"], item["mtime_ns"]) not in seen_keys
                    and (kind_set is None or item["kind"] in kind_set)
                ]
                tokens = [t.casefold() for t in body.query.split() if len(t) >= 2]
                path_matched = [
                    item for item in remaining
                    if tokens and any(token in item["relative_path"].casefold() for token in tokens)
                ]
                extras = path_matched[: max(0, body.limit - len(hits))]
                used_gallery_fallback = False
                if not hits and not extras and remaining:
                    extras = remaining[: body.limit]
                    used_gallery_fallback = True
                if extras:
                    current_extras = await asyncio.to_thread(
                        attach_current_index_paths, adapter.settings, extras
                    )
                    extra_raw_hits = [
                        {
                            "path": str(item["path"]),
                            "kind": item["kind"],
                            "segment": "visual" if item["kind"] == "video" else "name",
                            "loc": item["frame_ms"] / 1000 if item["frame_ms"] is not None else 0,
                            "score": 0.0,
                            "excerpt": None,
                            "info": {},
                            "modified": item["mtime_ns"] / 1_000_000_000,
                            "size": item["size"],
                        }
                        for item in current_extras
                    ]
                    extra_registered = await asyncio.to_thread(
                        adapter.register_hits,
                        extra_raw_hits,
                        session.session_id,
                        session_secret=session.session_secret or session.session_id,
                    )
                    for item, safe in zip(current_extras, extra_registered):
                        if safe is None:
                            continue
                        safe["people"] = item["people"]
                        safe["match_band"] = item["match_band"]
                        safe["frame_ms"] = item["frame_ms"]
                        hits.append(safe)
                        for person in item["people"]:
                            facets[(person["id"], person["name"])] += 1
                        if len(hits) >= body.limit:
                            break
                    response_total = max(response_total, len(hits), all_total if used_gallery_fallback else len(hits))
                    if used_gallery_fallback:
                        fallback_msg = (
                            f"No exact scene matches for '{body.query}' with the selected people; "
                            "showing their indexed appearances."
                        )
                        warning_text = f"{warning_text}; {fallback_msg}" if warning_text else fallback_msg
            if len(hits) >= body.limit or search_limit == 2000:
                return {
                    "query": body.query,
                    "mode": body.mode,
                    "meaning": raw.get("meaning", False),
                    "strong": strong,
                    "timings_ms": raw.get("ms", {}),
                    "warning": warning_text,
                    "total": response_total,
                    "hits": hits,
                    "people_facets": [
                        {"id": person_id, "name": name, "count": count}
                        for (person_id, name), count in facets.items()
                    ],
                    "widened_to": search_limit,
                    "limited_to_top": True,
                }
    except PeopleSearchUnavailable:
        raise
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="DigUp could not process this search") from exc
    except (ScanSafetyError, OSError, sqlite3.Error):
        return await _text_search_without_people(
            body, adapter, session,
            "People filtering is unavailable; showing text-only results.",
        )
    raise RuntimeError("Person-aware search did not return a result")


def _person_gallery(
    body: SearchRequest,
    adapter,
    face_service,
    session: AuthenticatedSession,
) -> dict:
    modified_from_ns, modified_before_ns = _modified_bounds(body)
    appearances, total = search_appearances(
        face_service.config,
        people_ids=tuple(body.people),
        people_mode=body.people_mode,
        exclude_people=tuple(body.exclude_people),
        limit=body.limit,
        offset=body.offset,
        modified_from_ns=modified_from_ns,
        modified_before_ns=modified_before_ns,
    )
    current = attach_current_index_paths(adapter.settings, appearances)
    raw_hits = [
        {
            "path": str(appearance["path"]),
            "kind": appearance["kind"],
            "segment": "visual" if appearance["kind"] == "video" else "name",
            "loc": appearance["frame_ms"] / 1000 if appearance["frame_ms"] is not None else 0,
            "score": 0.0,
            "excerpt": None,
            "info": {},
            "modified": appearance["mtime_ns"] / 1_000_000_000,
            "size": appearance["size"],
        }
        for appearance in current
    ]
    registered = adapter.register_hits(
        raw_hits,
        session.session_id,
        session_secret=session.session_secret or session.session_id,
    )
    hits = []
    facets: Counter[tuple[str, str]] = Counter()
    for appearance, safe in zip(current, registered):
        if safe is None:
            continue
        safe["people"] = appearance["people"]
        safe["match_band"] = appearance["match_band"]
        safe["frame_ms"] = appearance["frame_ms"]
        hits.append(safe)
        for person in appearance["people"]:
            facets[(person["id"], person["name"])] += 1
    return {
        "query": "",
        "mode": body.mode,
        "meaning": False,
        "strong": len(hits),
        "timings_ms": {},
        "warning": None,
        "total": total,
        "hits": hits,
        "people_facets": [
            {"id": person_id, "name": name, "count": count}
            for (person_id, name), count in facets.items()
        ],
    }


@router.get("/archive", response_model=ArchiveListing)
def browse_archive(
    request: Request,
    response: Response,
    session: AuthenticatedSession = Depends(current_session),
    source_id: str | None = None,
    folder: str = Query(default=".", max_length=1024),
    q: str = Query(default="", max_length=200),
    media_type: str | None = Query(default=None, pattern="^(image|video|audio|document|screenshot)$"),
    state: str | None = Query(default=None, pattern="^(done|partial|pending|failed|skipped|unindexed|unknown)$"),
    extension: str | None = Query(default=None, pattern="^[a-zA-Z0-9]{1,12}$"),
    min_size: int | None = Query(default=None, ge=0),
    max_size: int | None = Query(default=None, ge=0),
    modified_after: float | None = None,
    modified_before: float | None = None,
    sort: str = Query(default="name", pattern="^(name|modified|size|state)$"),
    direction: str = Query(default="asc", pattern="^(asc|desc)$"),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=10_000_000),
):
    """List supported files in configured roots and annotate them from DigUp's read-only index."""
    response.headers["Cache-Control"] = "private, no-store"
    settings_service = request.app.state.settings_service
    configured = settings_service.configured_archive_roots()
    sources = [ArchiveSource(**settings_service._public_entry(item)) for item in configured]
    empty = dict(sources=sources, source_id=None, folder=None, breadcrumbs=[], folders=[], items=[],
                 total=0, limit=limit, offset=offset, schema_version=None)
    if source_id is None:
        return empty
    selected = next((item for item in configured if item.id == source_id), None)
    if selected is None:
        raise HTTPException(status_code=404, detail="Archive source was not found")
    try:
        root = Path(selected.path).resolve(strict=True)
        if not root.is_dir():
            raise OSError
    except OSError as exc:
        raise HTTPException(status_code=503, detail="Configured archive source is unavailable") from exc
    if folder != "." and (folder.startswith("/") or "\\" in folder or "\x00" in folder or
                           any(part in ("", ".", "..") for part in folder.split("/"))):
        raise HTTPException(status_code=422, detail="Invalid archive folder")
    relative_parts = () if folder == "." else tuple(folder.split("/"))
    try:
        current = root.joinpath(*relative_parts).resolve(strict=True)
        current.relative_to(root)
        if not current.is_dir():
            raise ValueError
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="Archive folder was not found") from exc
    engine_settings = _adapter(request).settings
    exclusions = tuple(path.resolve() for path in engine_settings.excluded_folders)
    if any(current == excluded or excluded in current.parents for excluded in exclusions):
        raise HTTPException(status_code=404, detail="Archive folder was not found")

    if min_size is not None and max_size is not None and min_size > max_size:
        raise HTTPException(status_code=422, detail="Minimum file size must not exceed maximum")
    try:
        folders, file_rows = _scan_archive_folder(current, root, exclusions)
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="Configured archive folder cannot be listed") from exc

    # The root is the unified view (recursive); opening a folder shows only its immediate files.
    # shortcut: walk the source on each request, upgrade to a filesystem cache if large roots make listing slow.
    if folder != ".":
        file_rows = [row for row in file_rows if Path(row["path"]).parent == current]
    paths = [row["path"] for row in file_rows]
    index_rows: dict[str, tuple[str, str, str]] = {}
    index_version = None
    index_file = engine_settings.index_dir / "index.sqlite"
    if index_file.is_file() and paths:
        uri = f"file:{quote(str(index_file.resolve()), safe='/')}?mode=ro"
        try:
            with closing(sqlite3.connect(uri, uri=True, timeout=2)) as db:
                version = db.execute("PRAGMA user_version").fetchone()[0]
                if version == 5:
                    for start in range(0, len(paths), 500):
                        batch = paths[start:start + 500]
                        marks = ",".join("?" for _ in batch)
                        for indexed_path, indexed_kind, indexed_state, info in db.execute(
                            f"SELECT path,kind,state,info FROM files WHERE path IN ({marks})", batch
                        ):
                            index_rows[indexed_path] = (indexed_kind, indexed_state, info)
                    index_version = version
        except sqlite3.Error:
            index_rows.clear()

    needle = q.casefold()
    normalized_extension = extension.lower().lstrip(".") if extension else None
    selected_rows = []
    for row in file_rows:
        actual = Path(row["path"])
        relative_path = actual.relative_to(root).as_posix()
        kind = row["kind"]
        indexed = index_rows.get(str(actual))
        file_state = indexed[1] if indexed else "unindexed" if index_version == 5 else "unknown"
        info_text = indexed[2] if indexed else "{}"
        if media_type == "document" and kind not in ("pdf", "doc"):
            continue
        if media_type and media_type != "document" and kind != media_type:
            continue
        if state and file_state != state:
            continue
        if needle and needle not in relative_path.casefold():
            continue
        if normalized_extension and actual.suffix.lower().lstrip(".") != normalized_extension:
            continue
        if min_size is not None and row["size"] < min_size or max_size is not None and row["size"] > max_size:
            continue
        if modified_after is not None and row["modified"] < modified_after:
            continue
        if modified_before is not None and row["modified"] > modified_before:
            continue
        try:
            info = json.loads(info_text or "{}")
        except (TypeError, json.JSONDecodeError):
            info = {}
        metadata = {str(key): str(value) for key, value in info.items() if value is not None and isinstance(value, (str, int, float, bool))} if isinstance(info, dict) else {}
        selected_rows.append({"path": str(actual), "kind": kind, "size": row["size"],
                              "modified": row["modified"], "state": file_state, "info": metadata,
                              "relative_path": relative_path, "segment": "name", "score": 0.0,
                              "excerpt": None, "loc": None, "loc_end": None})

    total = len(selected_rows)
    sort_key = {"name": lambda row: (row["relative_path"].casefold(), row["relative_path"]),
                "modified": lambda row: (row["modified"], row["relative_path"]),
                "size": lambda row: (row["size"], row["relative_path"]),
                "state": lambda row: (row["state"], row["relative_path"])}[sort]
    selected_rows.sort(key=lambda row: row["relative_path"])
    selected_rows.sort(key=sort_key, reverse=direction == "desc")
    page_rows = selected_rows[offset:offset + limit]
    adapter = _adapter(request)
    registered = adapter.register_hits(
        page_rows,
        session.session_id,
        session_secret=session.session_secret or session.session_id,
        root_hint=root,
        archive=True,
    )
    items: list[ArchiveItem] = []
    for row, safe in zip(page_rows, registered):
        if safe is None:
            continue
        items.append(ArchiveItem(**safe, relative_path=str(row["relative_path"]),
                                 source_id=source_id, source_name=selected.name,
                                 processing_state=str(row["state"])))
    return ArchiveListing(sources=sources, source_id=source_id, folder=folder,
                          breadcrumbs=_archive_breadcrumbs(selected.name, relative_parts),
                          folders=folders, items=items, total=total, limit=limit, offset=offset,
                          schema_version=index_version)


def _scan_archive_folder(current: Path, root: Path,
                         exclusions: tuple[Path, ...]) -> tuple[list[ArchiveFolder], list[dict[str, object]]]:
    files: list[dict[str, object]] = []
    folder_counts: dict[Path, int] = {}
    immediate_folders: list[Path] = []

    def walk(directory: Path, first_folder: Path | None = None) -> None:
        with os.scandir(directory) as entries:
            for entry in entries:
                try:
                    if entry.name.startswith(".") or entry.is_symlink():
                        continue
                    path = Path(entry.path)
                    if entry.is_dir(follow_symlinks=False):
                        resolved = path.resolve(strict=True)
                        resolved.relative_to(root)
                        if any(resolved == excluded or excluded in resolved.parents for excluded in exclusions):
                            continue
                        if directory == current:
                            immediate_folders.append(resolved)
                            folder_counts[resolved] = 0
                        try:
                            walk(resolved, first_folder or resolved)
                        except (OSError, ValueError):
                            continue
                        continue
                    if not entry.is_file(follow_symlinks=False):
                        continue
                    resolved = path.resolve(strict=True)
                    resolved.relative_to(root)
                    if any(resolved == excluded or excluded in resolved.parents for excluded in exclusions):
                        continue
                    kind = _archive_file_kind(resolved)
                    if kind is None:
                        continue
                    stat_result = entry.stat(follow_symlinks=False)
                except (OSError, ValueError):
                    continue
                files.append({"path": str(resolved), "kind": kind, "size": stat_result.st_size,
                              "modified": stat_result.st_mtime})
                if first_folder is not None:
                    folder_counts[first_folder] = folder_counts.get(first_folder, 0) + 1

    walk(current)
    folders = [ArchiveFolder(name=path.name, relative_path=path.relative_to(root).as_posix(),
                             file_count=folder_counts[path])
               for path in sorted(immediate_folders, key=lambda item: item.name.casefold())]
    return folders, files


def _archive_file_kind(path: Path) -> str | None:
    extension = path.suffix.lower().lstrip(".")
    if extension in {"jpg", "jpeg", "jpe", "jfif", "png", "gif", "bmp", "tif", "tiff", "webp", "heic", "heif", "avif", "psd", "tga", "pnm", "ppm", "pgm", "cr2", "nef", "arw", "dng", "raf", "orf", "rw2"}:
        if path.name.startswith(("Screenshot", "Screen Shot", "CleanShot", "SCR-")):
            return "screenshot"
        try:
            if os.getxattr(path, "com.apple.metadata:kMDItemIsScreenCapture"):
                return "screenshot"
        except (AttributeError, OSError):
            pass
        return "image"
    if extension == "pdf":
        return "pdf"
    if extension in {"txt", "text", "md", "markdown", "typ", "rtf", "docx", "doc", "odt", "html", "htm", "xlsx", "pptx", "ods", "odp"}:
        return "doc"
    if extension in {"mp3", "m4a", "m4b", "aac", "wav", "wave", "flac", "ogg", "oga", "opus", "aiff", "aif", "wma", "amr", "caf", "mka"}:
        return "audio"
    if extension in {"mp4", "m4v", "mov", "mkv", "webm", "avi", "wmv", "flv", "3gp", "3g2", "mpg", "mpeg", "m2v", "ogv", "mxf"}:
        return "video"
    return None


def _archive_breadcrumbs(root_name: str, parts: tuple[str, ...]) -> list[ArchiveFolder]:
    crumbs = [ArchiveFolder(name=root_name, relative_path=".")]
    for index, name in enumerate(parts):
        crumbs.append(ArchiveFolder(name=name, relative_path="/".join(parts[:index + 1])))
    return crumbs


@router.get("/indexing/status", response_model=IndexingStatus)
async def indexing_status(request: Request,
                          _session: AuthenticatedSession = Depends(require_roles(
                              "SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"))):
    try:
        return await _adapter(request).indexing_status()
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc


@router.post("/indexing/sync", status_code=202,
             responses={409: {"description": "Indexing is unavailable until incomplete crawls are safe"}})
async def indexing_sync(
    request: Request,
    _session: AuthenticatedSession = Depends(require_roles("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR")),
    _csrf: None = Depends(require_csrf),
):
    try:
        result = await _adapter(request).index_job.start()
        audit_action(request, _session, "archive.indexing_started")
        return result
    except DigUpConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/indexing/stop", status_code=202)
async def indexing_stop(
    request: Request,
    _session: AuthenticatedSession = Depends(require_roles("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR")),
    _csrf: None = Depends(require_csrf),
):
    result = await _adapter(request).index_job.stop()
    audit_action(request, _session, "archive.indexing_stopped")
    return result


@router.post("/indexing/backfill")
async def indexing_backfill(
    body: BackfillRequest,
    request: Request,
    session: AuthenticatedSession = Depends(require_roles("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR")),
    _csrf: None = Depends(require_csrf),
):
    try:
        result = await _adapter(request).index_job.set_backfill(body.enabled)
        audit_action(request, session, "archive.backfill_enabled" if body.enabled else "archive.backfill_disabled")
        return result
    except DigUpConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("/media/{handle}")
def media_metadata(handle: str, request: Request, response: Response,
                   session: AuthenticatedSession = Depends(current_session)):
    try:
        reference = _authorized_media(request, handle, session)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    hit = reference.hit
    info = hit.get("info") if isinstance(hit.get("info"), dict) else {}
    source_relative_path = None
    current_size = None
    if hit.get("kind") in ("image", "screenshot", "video"):
        try:
            source_relative_path = reference.path.relative_to(reference.root).as_posix()
            current_size = reference.path.stat().st_size
        except ValueError as exc:
            raise HTTPException(status_code=403, detail="Media is outside configured archive roots") from exc
        except OSError as exc:
            raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    response.headers["Cache-Control"] = "private, no-store"
    return {
        "name": reference.path.name,
        "kind": hit.get("kind"),
        "segment": hit.get("segment"),
        "location": hit.get("loc"),
        "location_end": hit.get("loc_end"),
        "modified": hit.get("modified"),
        "size": hit.get("size"),
        "metadata": info,
        "excerpt": hit.get("excerpt"),
        "source_relative_path": source_relative_path,
        "current_size": current_size,
    }


@router.get(
    "/media/{handle}/similar",
    response_model=SimilarSearchResponse,
    response_model_exclude_unset=True,
)
async def media_similar(
    handle: str,
    request: Request,
    response: Response,
    limit: int = Query(default=12, ge=1, le=100),
    kinds: list[DigUpKind] | None = Query(default=None),
    session: AuthenticatedSession = Depends(current_session),
):
    response.headers["Cache-Control"] = "private, no-store"
    auth_db = getattr(request.state, "auth_db", None)
    if auth_db is not None and not check_rate_limit(
        auth_db,
        "media_similar_search",
        session.user_id,
        limit=60,
        window_seconds=60,
    ):
        raise HTTPException(status_code=429, detail="Too many similar-item searches; try again later")

    try:
        reference = _authorized_media(request, handle, session)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc

    adapter = _adapter(request)
    query_text, derived_terms = await asyncio.to_thread(
        extract_file_semantic_terms,
        adapter.settings.index_dir,
        reference,
    )
    if not query_text:
        return {
            "query": "",
            "mode": "hybrid",
            "meaning": False,
            "strong": 0,
            "timings_ms": {},
            "warning": None,
            "total": 0,
            "hits": [],
            "source_handle": handle,
            "source_name": reference.path.name,
            "derived_terms": derived_terms,
        }

    candidate_limit = min(100, limit + 5)
    try:
        raw = await adapter.search_candidates(
            query_text,
            None if reference.code else kinds,
            "hybrid",
            candidate_limit,
            session_id=session.session_id,
            code=reference.code,
        )
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="DigUp could not process this search") from exc

    try:
        source_resolved = reference.path.resolve(strict=False)
    except OSError:
        source_resolved = reference.path

    raw_hits = raw.get("hits", [])
    filtered_entries: list[tuple[int, dict]] = []
    for orig_idx, raw_hit in enumerate(raw_hits):
        raw_path = raw_hit.get("path")
        if isinstance(raw_path, str):
            try:
                if Path(raw_path).resolve(strict=False) == source_resolved:
                    continue
            except OSError:
                if raw_path == str(reference.path):
                    continue
        filtered_entries.append((orig_idx, raw_hit))

    registered = await asyncio.to_thread(
        adapter.register_hits,
        [entry[1] for entry in filtered_entries],
        session.session_id,
        session_secret=session.session_secret or session.session_id,
        code=reference.code,
    )
    hits = []
    strong = 0
    raw_strong = raw.get("strong", 0)
    for (orig_idx, _raw_hit), safe in zip(filtered_entries, registered):
        if safe is None or safe.get("id") == handle:
            continue
        hits.append(safe)
        if orig_idx < raw_strong:
            strong += 1
        if len(hits) >= limit:
            break

    return {
        "query": query_text,
        "mode": "hybrid",
        "meaning": raw.get("meaning", False),
        "strong": strong,
        "timings_ms": raw.get("ms", {}),
        "warning": raw.get("warning"),
        "total": len(hits),
        "hits": hits,
        "source_handle": handle,
        "source_name": reference.path.name,
        "derived_terms": derived_terms,
    }


@router.get("/media/{handle}/faces")
def media_faces(
    handle: str,
    request: Request,
    response: Response,
    session: AuthenticatedSession = Depends(
        require_roles("SUPER_ADMIN", "ADMIN", "REVIEWER")
    ),
):
    audit_action(request, session, "faces.media_faces_viewed")
    response.headers["Cache-Control"] = "private, no-store"
    face_service = getattr(request.app.state, "faces", None)
    if face_service is None:
        return {"faces": [], "warning": "People matches are unavailable."}
    try:
        enabled = face_service.is_enabled()
    except sqlite3.Error as exc:
        raise HTTPException(status_code=503, detail="People matching is unavailable") from exc
    if not enabled:
        return {"faces": [], "warning": "People matching is disabled."}
    try:
        reference = _authorized_media(request, handle, session)
        if reference.hit.get("kind") not in {"image", "screenshot", "video"}:
            return {"faces": []}
        metadata = reference.path.stat()
        relative_path = reference.path.relative_to(reference.root).as_posix()
        face_service.audit_media_faces_view(
            actor_user_id=session.user_id,
            request_id=getattr(request.state, "request_id", None),
        )
        return {
            "faces": faces_for_media(
                face_service.config,
                root_id=source_root_id(reference.root),
                relative_path=relative_path,
                size=metadata.st_size,
                mtime_ns=metadata.st_mtime_ns,
                include_confidence=session.role in ("SUPER_ADMIN", "ADMIN"),
            )
        }
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    except OSError as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc


@router.post("/media/{handle}/faces/{person_id}/reject")
def reject_media_person_match(
    handle: str,
    person_id: str,
    request: Request,
    session: AuthenticatedSession = Depends(
        require_roles("SUPER_ADMIN", "ADMIN", "REVIEWER")
    ),
    _csrf: None = Depends(require_csrf),
):
    face_service = getattr(request.app.state, "faces", None)
    if face_service is None:
        raise HTTPException(status_code=503, detail="People matches are unavailable")
    try:
        enabled = face_service.is_enabled()
    except sqlite3.Error as exc:
        raise HTTPException(status_code=503, detail="People matching is unavailable") from exc
    if not enabled:
        raise HTTPException(status_code=503, detail="People matching is disabled")
    try:
        reference = _authorized_media(request, handle, session)
        if reference.hit.get("kind") not in {"image", "screenshot", "video"}:
            raise HTTPException(status_code=422, detail="This media type has no face matches")
        metadata = reference.path.stat()
        relative_path = reference.path.relative_to(reference.root).as_posix()
        count = face_service.reject_search_match(
            actor_user_id=session.user_id,
            request_id=getattr(request.state, "request_id", None),
            root_id=source_root_id(reference.root),
            relative_path=relative_path,
            size=metadata.st_size,
            mtime_ns=metadata.st_mtime_ns,
            person_id=person_id,
        )
        audit_action(request, session, "faces.search_match_rejected")
        return {"rejected": True, "count": count}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Person match was not found") from exc
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    except OSError as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc


@router.get("/media/{handle}/image-metadata", response_model=PhotographyMetadata)
def image_media_metadata(
    handle: str,
    request: Request,
    response: Response,
    session: AuthenticatedSession = Depends(current_session),
):
    try:
        reference = _authorized_media(request, handle, session)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    kind = reference.hit.get("kind")
    if kind not in ("image", "screenshot", "video"):
        raise HTTPException(status_code=415, detail="Photography metadata is available for image and video results only")
    try:
        metadata = image_metadata(reference.path, kind)
        response.headers["Cache-Control"] = "private, no-store"
        return metadata
    except MetadataToolUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except MetadataExtractionFailed as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _file_identity(info: os.stat_result) -> tuple[int, int, int, int, int]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _stream_checksum(stream: BinaryIO) -> str:
    digest = hashlib.sha256()
    while chunk := stream.read(1024 * 1024):
        digest.update(chunk)
    return digest.hexdigest()


@router.get("/media/{handle}/checksum", response_model=CurrentChecksum)
def media_checksum(handle: str, request: Request, response: Response,
                   session: AuthenticatedSession = Depends(current_session)):
    try:
        reference = _authorized_media(request, handle, session)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    if reference.hit.get("kind") not in ("image", "screenshot", "video"):
        raise HTTPException(status_code=415, detail="Checksum is available for image and video results only")
    if not _checksum_slots.acquire(blocking=False):
        raise HTTPException(status_code=503, detail="Checksum service is busy")
    try:
        try:
            before = reference.path.stat(follow_symlinks=False)
            flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
            fd = os.open(reference.path, flags)
            with os.fdopen(fd, "rb") as stream:
                opened = os.fstat(stream.fileno())
                if not stat.S_ISREG(opened.st_mode) or _file_identity(before) != _file_identity(opened):
                    raise HTTPException(status_code=409, detail="Media changed while calculating checksum")
                try:
                    verified = _adapter(request).media(handle, session_id=session.session_id)
                except MediaNotFound as exc:
                    raise HTTPException(status_code=404, detail=str(exc)) from exc
                except MediaForbidden as exc:
                    raise HTTPException(status_code=403, detail=str(exc)) from exc
                if _file_identity(verified.path.stat(follow_symlinks=False)) != _file_identity(opened):
                    raise HTTPException(status_code=409, detail="Media changed while calculating checksum")
                digest = _stream_checksum(stream)
                after = os.fstat(stream.fileno())
            current = reference.path.stat(follow_symlinks=False)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
        except OSError as exc:
            raise HTTPException(status_code=422, detail="Media checksum could not be calculated") from exc
        if _file_identity(opened) != _file_identity(after) or _file_identity(after) != _file_identity(current):
            raise HTTPException(status_code=409, detail="Media changed while calculating checksum")
        try:
            verified = _adapter(request).media(handle, session_id=session.session_id)
        except MediaNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except MediaForbidden as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        try:
            if _file_identity(verified.path.stat(follow_symlinks=False)) != _file_identity(after):
                raise HTTPException(status_code=409, detail="Media changed while calculating checksum")
        except OSError as exc:
            raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
        response.headers["Cache-Control"] = "private, no-store"
        return {"sha256": digest}
    finally:
        _checksum_slots.release()


from app.engine.preview_cache import ALLOWED_PREVIEW_PIXELS, PreviewCache


def _preview_cache() -> PreviewCache:
    return PreviewCache()


def _validate_preview_pixels(pixels: int) -> None:
    if pixels not in ALLOWED_PREVIEW_PIXELS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported preview size; allowed sizes are 320, 640, 1024, 2048",
        )


def _etag_matches(header_value: str | None, etag: str) -> bool:
    if not header_value:
        return False
    return any(part.strip() in (etag, f"W/{etag}", "*") for part in header_value.split(","))


_SAFE_RENDER_ERRORS = frozenset({
    "PDF page is outside the indexed document",
    "Video timestamp is outside the indexed clip",
})


def _safe_render_error(exc: ValueError) -> str:
    message = str(exc)
    if message in _SAFE_RENDER_ERRORS:
        return message
    return "DigUp could not render a preview for this file"


def _lookup_preview_cache(
    request: Request,
    handle: str,
    session: AuthenticatedSession,
    *,
    loc: float | None,
    pixels: int,
    frame_only: bool,
) -> tuple[PreviewCache, str, str, Path | None]:
    reference = _authorized_media(request, handle, session)
    stat_info = reference.path.stat()
    cache = _preview_cache()
    if loc is not None:
        effective_loc: float | None = loc
    else:
        raw_hit_loc = reference.hit.get("loc")
        effective_loc = (
            float(raw_hit_loc)
            if isinstance(raw_hit_loc, (int, float)) and not isinstance(raw_hit_loc, bool)
            else None
        )
    key = cache.cache_key(
        reference.path,
        size=stat_info.st_size,
        mtime_ns=stat_info.st_mtime_ns,
        loc=effective_loc,
        pixels=pixels,
        frame_only=frame_only,
    )
    etag = cache.etag_for(key)
    cached = cache.get(key)
    return cache, key, etag, cached


@router.get("/media/{handle}/preview")
async def media_preview(
    handle: str,
    request: Request,
    loc: float | None = Query(default=None, ge=0),
    pixels: int = Query(default=1024, ge=64, le=2048),
    session: AuthenticatedSession = Depends(current_session),
):
    _validate_preview_pixels(pixels)
    try:
        cache, key, etag, cached = await asyncio.to_thread(
            _lookup_preview_cache,
            request,
            handle,
            session,
            loc=loc,
            pixels=pixels,
            frame_only=False,
        )
        if cached is not None and _etag_matches(request.headers.get("if-none-match"), etag):
            return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "private, max-age=3600"})
        if cached is not None:
            return _preview_response(cached, etag=etag)
        preview = await _adapter(request).render(handle, at=loc, pixels=pixels,
                                                 session_id=session.session_id)
        stored = await asyncio.to_thread(cache.put, key, preview)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    except MediaUnsupported as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=_safe_render_error(exc)) from exc
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    return _preview_response(stored, etag=etag)


@router.get("/media/{handle}/frame")
async def video_frame(
    handle: str,
    request: Request,
    at: float = Query(ge=0),
    pixels: int = Query(default=1024, ge=64, le=2048),
    session: AuthenticatedSession = Depends(current_session),
):
    _validate_preview_pixels(pixels)
    try:
        cache, key, etag, cached = await asyncio.to_thread(
            _lookup_preview_cache,
            request,
            handle,
            session,
            loc=at,
            pixels=pixels,
            frame_only=True,
        )
        if cached is not None and _etag_matches(request.headers.get("if-none-match"), etag):
            return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "private, max-age=3600"})
        if cached is not None:
            return _preview_response(cached, etag=etag)
        preview = await _adapter(request).render(handle, at=at, pixels=pixels, frame_only=True,
                                                 session_id=session.session_id)
        stored = await asyncio.to_thread(cache.put, key, preview)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    except MediaUnsupported as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=_safe_render_error(exc)) from exc
    except DigUpTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except DigUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    return _preview_response(stored, etag=etag)


_STORYBOARD_FRAME_WIDTH = 160
_STORYBOARD_FRAME_HEIGHT = 90
_STORYBOARD_MAX_FRAMES = 6


def _storyboard_cache_key(source_path: Path, *, size: int, mtime_ns: int) -> str:
    payload = f"{source_path.resolve()}|{size}|{mtime_ns}|storyboard:{_STORYBOARD_MAX_FRAMES}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _lookup_storyboard_cache(source_path: Path) -> tuple[PreviewCache, str, tuple[bytes, int] | None]:
    stat_info = source_path.stat()
    cache = _preview_cache()
    key = _storyboard_cache_key(source_path, size=stat_info.st_size, mtime_ns=stat_info.st_mtime_ns)
    cached = cache.get(key)
    if cached is not None:
        from PIL import Image, UnidentifiedImageError

        try:
            data = cached.read_bytes()
            with Image.open(io.BytesIO(data)) as img:
                frame_count = max(1, img.width // _STORYBOARD_FRAME_WIDTH)
            return cache, key, (data, frame_count)
        except (OSError, UnidentifiedImageError):
            pass
    return cache, key, None


def _render_video_storyboard(path: Path) -> tuple[bytes, int]:
    from PIL import Image, UnidentifiedImageError

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise HTTPException(
            status_code=503,
            detail="Video storyboard tool is not available on the server",
        )

    primary_vf = (
        f"thumbnail=24,"
        f"scale={_STORYBOARD_FRAME_WIDTH}:{_STORYBOARD_FRAME_HEIGHT}:force_original_aspect_ratio=decrease,"
        f"pad={_STORYBOARD_FRAME_WIDTH}:{_STORYBOARD_FRAME_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=222222"
    )
    fallback_vf = (
        f"scale={_STORYBOARD_FRAME_WIDTH}:{_STORYBOARD_FRAME_HEIGHT}:force_original_aspect_ratio=decrease,"
        f"pad={_STORYBOARD_FRAME_WIDTH}:{_STORYBOARD_FRAME_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=222222"
    )

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = Path(tmp_dir)
        out_pattern = tmp_path / "frame_%02d.jpg"

        def _run_ffmpeg(vf_filter: str) -> None:
            subprocess.run(
                [
                    ffmpeg,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-i",
                    str(path),
                    "-vf",
                    vf_filter,
                    "-frames:v",
                    str(_STORYBOARD_MAX_FRAMES),
                    "-q:v",
                    "5",
                    str(out_pattern),
                ],
                stdin=subprocess.DEVNULL,
                check=False,
                capture_output=True,
                timeout=15,
            )

        try:
            _run_ffmpeg(primary_vf)
            frame_paths = sorted(tmp_path.glob("frame_*.jpg"))[:_STORYBOARD_MAX_FRAMES]
            if not frame_paths:
                _run_ffmpeg(fallback_vf)
                frame_paths = sorted(tmp_path.glob("frame_*.jpg"))[:_STORYBOARD_MAX_FRAMES]
        except subprocess.TimeoutExpired as exc:
            raise HTTPException(
                status_code=504,
                detail="Video storyboard generation timed out",
            ) from exc
        except OSError as exc:
            raise HTTPException(
                status_code=503,
                detail="Video storyboard tool could not be executed",
            ) from exc

        if not frame_paths:
            raise HTTPException(
                status_code=422,
                detail="Could not extract storyboard frames for this video",
            )

        opened_frames: list[Image.Image] = []
        try:
            for fp in frame_paths:
                with Image.open(fp) as raw_img:
                    rgb = raw_img.convert("RGB")
                    if rgb.size != (_STORYBOARD_FRAME_WIDTH, _STORYBOARD_FRAME_HEIGHT):
                        rgb = rgb.resize((_STORYBOARD_FRAME_WIDTH, _STORYBOARD_FRAME_HEIGHT))
                    opened_frames.append(rgb)

            if not opened_frames:
                raise HTTPException(
                    status_code=422,
                    detail="Could not extract storyboard frames for this video",
                )

            strip = Image.new(
                "RGB",
                (_STORYBOARD_FRAME_WIDTH * len(opened_frames), _STORYBOARD_FRAME_HEIGHT),
                (34, 34, 34),
            )
            for idx, frame in enumerate(opened_frames):
                strip.paste(frame, (idx * _STORYBOARD_FRAME_WIDTH, 0))

            buf = io.BytesIO()
            strip.save(buf, format="JPEG", quality=82)
            return buf.getvalue(), len(opened_frames)
        except HTTPException:
            raise
        except (OSError, UnidentifiedImageError) as exc:
            raise HTTPException(
                status_code=422,
                detail="Could not generate storyboard for this video",
            ) from exc
        finally:
            for frame in opened_frames:
                frame.close()


def _store_storyboard_in_cache(cache: PreviewCache, key: str, jpeg_bytes: bytes) -> None:
    try:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_file = Path(tmp_dir) / "storyboard.jpg"
            tmp_file.write_bytes(jpeg_bytes)
            cache.put(key, tmp_file)
    except OSError:
        pass


@router.get("/media/{handle}/storyboard")
async def media_storyboard(
    handle: str,
    request: Request,
    session: AuthenticatedSession = Depends(current_session),
):
    auth_db = getattr(request.state, "auth_db", None)
    if auth_db is not None and not check_rate_limit(
        auth_db,
        "media_storyboard",
        session.session_id,
        limit=60,
        window_seconds=60,
    ):
        raise HTTPException(status_code=429, detail="Too many storyboard requests; please wait a moment")

    try:
        reference = _authorized_media(request, handle, session)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc

    if reference.hit.get("kind") != "video":
        raise HTTPException(status_code=400, detail="Storyboard is only available for video files")

    try:
        cache, key, cached = await asyncio.to_thread(_lookup_storyboard_cache, reference.path)
    except OSError as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc

    if cached is not None:
        jpeg_bytes, frame_count = cached
        return Response(
            content=jpeg_bytes,
            media_type="image/jpeg",
            headers={
                "Cache-Control": "private, max-age=3600",
                "X-Storyboard-Frames": str(frame_count),
            },
        )

    jpeg_bytes, frame_count = await asyncio.to_thread(_render_video_storyboard, reference.path)
    await asyncio.to_thread(_store_storyboard_in_cache, cache, key, jpeg_bytes)
    return Response(
        content=jpeg_bytes,
        media_type="image/jpeg",
        headers={
            "Cache-Control": "private, max-age=3600",
            "X-Storyboard-Frames": str(frame_count),
        },
    )


@router.get("/media/{handle}/download")
def media_download(handle: str, request: Request,
                   session: AuthenticatedSession = Depends(current_session)):
    try:
        reference = _authorized_media(request, handle, session)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    return FileResponse(
        reference.path,
        filename=reference.path.name,
        media_type="application/octet-stream",
        content_disposition_type="attachment",
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/media/{handle}/stream")
def media_stream(handle: str, request: Request,
                 session: AuthenticatedSession = Depends(current_session)):
    try:
        reference = _authorized_media(request, handle, session)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    kind = reference.hit.get("kind")
    if kind not in ("audio", "video"):
        raise HTTPException(status_code=415, detail="Playback is available for audio and video results only")
    guessed = mimetypes.guess_type(reference.path.name)[0]
    media_type = guessed if guessed and guessed.startswith(f"{kind}/") else "application/octet-stream"
    return FileResponse(reference.path, media_type=media_type, headers={
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    })


_OPEN_LOCAL_ALLOWED_KINDS = frozenset({"image", "screenshot", "pdf", "audio", "video"})
_OPEN_LOCAL_ALLOWED_EXTENSIONS = frozenset({
    "jpg", "jpeg", "jpe", "jfif", "png", "gif", "bmp", "tif", "tiff",
    "webp", "heic", "heif", "avif", "psd", "tga", "pnm", "ppm", "pgm",
    "cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2",
    "pdf",
    "mp3", "m4a", "m4b", "aac", "wav", "wave", "flac", "ogg", "oga",
    "opus", "aiff", "aif", "wma", "amr", "caf", "mka",
    "mp4", "m4v", "mov", "mkv", "webm", "avi", "wmv", "flv", "3gp",
    "3g2", "mpg", "mpeg", "m2v", "ogv", "mxf",
})


@router.post("/media/{handle}/open-local")
def media_open_local(
    handle: str,
    request: Request,
    session: AuthenticatedSession = Depends(current_session),
    _csrf: None = Depends(require_csrf),
):
    from app.settings.native_picker import _local_origin

    try:
        if request.client is None or not ipaddress.ip_address(request.client.host).is_loopback:
            raise HTTPException(status_code=403, detail="Opening files locally is available on this machine only")
    except ValueError as exc:
        raise HTTPException(status_code=403, detail="Opening files locally is available on this machine only") from exc
    if os.getenv("IIHS_NATIVE_FOLDER_PICKER") != "1" or not _local_origin(request.app.state.settings.public_origin):
        raise HTTPException(status_code=503, detail="Opening files locally is disabled; enable it only for a local desktop deployment")
    try:
        reference = _authorized_media(request, handle, session)
    except MediaNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaForbidden as exc:
        raise HTTPException(status_code=404, detail="Media source is unavailable") from exc
    if not reference.path.is_file():
        raise HTTPException(status_code=404, detail="Media source is unavailable")
    kind = reference.hit.get("kind")
    ext = reference.path.suffix.lower().lstrip(".")
    if (
        reference.code
        or kind not in _OPEN_LOCAL_ALLOWED_KINDS
        or ext not in _OPEN_LOCAL_ALLOWED_EXTENSIONS
    ):
        raise HTTPException(status_code=415, detail="Opening this file type locally is not allowed")
    try:
        if sys.platform == "darwin":
            opener = shutil.which("open") or "/usr/bin/open"
            subprocess.run(
                [opener, str(reference.path)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5,
                check=False,
            )
        elif sys.platform == "win32":
            os.startfile(str(reference.path))  # type: ignore[attr-defined]
        else:
            opener = shutil.which("xdg-open")
            if opener is None:
                raise HTTPException(status_code=503, detail="Local file viewer is unavailable on this system")
            subprocess.run(
                [opener, str(reference.path)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5,
                check=False,
                start_new_session=True,
            )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(status_code=503, detail="Could not open the file in the local viewer") from exc
    audit_action(request, session, "archive.media_opened_local")
    return {"opened": True}


def _preview_response(path: Path, *, etag: str | None = None) -> FileResponse:
    headers = {
        "Cache-Control": "private, max-age=3600",
        "Content-Disposition": 'inline; filename="preview.jpg"',
    }
    if etag:
        headers["ETag"] = etag
    return FileResponse(path, media_type="image/jpeg", headers=headers)


_UPLOAD_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024  # 2 GB per uploaded file
_UPLOAD_MIN_FREE_BYTES = 256 * 1024 * 1024  # 256 MiB minimum free disk space
_BLOCKED_UPLOAD_EXTENSIONS = {
    "exe", "bat", "cmd", "com", "msi", "ps1", "psm1", "sh", "bash", "zsh",
    "dll", "so", "dylib", "vbs", "vbe", "js", "jse", "mjs", "cjs", "wsf",
    "scr", "pif", "app", "dmg", "pkg", "deb", "rpm",
    "command", "terminal", "workflow", "scpt", "py", "jar", "hta", "lnk",
    "url", "desktop", "svg", "html", "htm", "php", "rb", "pl",
}
_SAFE_FOLDER_RE = re.compile(r"[^A-Za-z0-9 _.-]+")


def _sanitize_upload_folder(raw: str) -> str:
    cleaned = _SAFE_FOLDER_RE.sub("_", raw.strip()).strip(" ._-")
    if not cleaned or cleaned in {".", ".."}:
        return datetime.now(timezone.utc).strftime("Upload_%Y-%m-%d")
    return cleaned[:80]


def _sanitize_upload_relative_path(raw: str) -> PurePosixPath:
    if not raw or "\x00" in raw or "\\" in raw:
        raise HTTPException(status_code=422, detail="Invalid upload file path")
    candidate = PurePosixPath(raw)
    if candidate.is_absolute() or not candidate.parts:
        raise HTTPException(status_code=422, detail="Invalid upload file path")
    safe_parts: list[str] = []
    for part in candidate.parts:
        if part in {"", ".", ".."} or part.startswith("."):
            raise HTTPException(status_code=422, detail="Hidden or parent-traversal paths are not allowed")
        safe_parts.append(part)
    return PurePosixPath(*safe_parts)


def _pick_upload_archive_root(adapter) -> Path:
    configured_override = os.getenv("IIHS_UPLOAD_ROOT", "").strip()
    if configured_override:
        override_path = Path(configured_override).expanduser()
        if not override_path.is_symlink() and override_path.is_dir():
            return override_path.resolve(strict=True)
    for root in adapter.settings.roots:
        if root.is_symlink():
            continue
        try:
            resolved = root.resolve(strict=True)
            if resolved.is_dir():
                return resolved
        except OSError:
            continue
    raise HTTPException(status_code=503, detail="No online archive folder is configured for uploads")


def _prepare_upload_target(adapter, rel: PurePosixPath, safe_folder: str) -> tuple[Path, Path, BinaryIO]:
    archive_root = _pick_upload_archive_root(adapter)
    uploads_root = (archive_root / "Uploads" / safe_folder).resolve()
    try:
        uploads_root.relative_to(archive_root)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid upload destination") from exc

    target_path = (uploads_root / Path(*rel.parts)).resolve()
    try:
        target_path.relative_to(uploads_root)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid upload file path") from exc

    target_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        free_bytes = shutil.disk_usage(target_path.parent).free
    except OSError as exc:
        raise HTTPException(status_code=503, detail="Could not verify available disk space for upload") from exc
    if free_bytes < _UPLOAD_MIN_FREE_BYTES:
        raise HTTPException(status_code=507, detail="Not enough free disk space for upload")

    if target_path.exists():
        stem, suffix = target_path.stem, target_path.suffix
        counter = 1
        while (target_path.parent / f"{stem}_{counter}{suffix}").exists() and counter < 10_000:
            counter += 1
        target_path = target_path.parent / f"{stem}_{counter}{suffix}"

    fd, temp_name = tempfile.mkstemp(prefix=".iihs-upload-", dir=target_path.parent)
    temp_path = Path(temp_name)
    try:
        output = os.fdopen(fd, "wb")
    except Exception:
        try:
            os.close(fd)
        except OSError:
            pass
        temp_path.unlink(missing_ok=True)
        raise
    return target_path, temp_path, output


def _flush_and_close_upload(output: BinaryIO) -> None:
    try:
        output.flush()
        os.fsync(output.fileno())
    finally:
        output.close()


def _finalize_upload_file(temp_path: Path, target_path: Path) -> None:
    try:
        os.link(temp_path, target_path)
    except FileExistsError as exc:
        raise HTTPException(status_code=409, detail="Upload destination already exists; retry the upload") from exc
    temp_path.unlink(missing_ok=True)


@router.post("/archive/upload")
async def upload_archive_file(
    request: Request,
    relative_path: str = Query(..., min_length=1, max_length=500),
    folder: str = Query(default="", max_length=120),
    trigger_index: bool = Query(default=False),
    session: AuthenticatedSession = Depends(
        require_roles("SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR", "REVIEWER", "EMPLOYEE")
    ),
    _csrf: None = Depends(require_csrf),
):
    from app.indexing.watcher import maybe_start_auto_indexing

    if not check_rate_limit(
        request.state.auth_db,
        "archive_upload",
        session.session_id,
        limit=300,
        window_seconds=60,
    ):
        raise HTTPException(status_code=429, detail="Too many uploads; please wait a moment")

    rel = _sanitize_upload_relative_path(relative_path)
    ext = rel.suffix.casefold().lstrip(".")
    adapter = _adapter(request)
    excluded_exts = {item.casefold().lstrip(".") for item in adapter.settings.excluded_extensions}
    if ext in _BLOCKED_UPLOAD_EXTENSIONS or ext in excluded_exts:
        raise HTTPException(status_code=422, detail="This file type is not allowed for archive upload")

    safe_folder = _sanitize_upload_folder(folder)
    target_path, temp_path, output = await asyncio.to_thread(
        _prepare_upload_target, adapter, rel, safe_folder
    )
    total_bytes = 0
    closed = False
    try:
        async for chunk in request.stream():
            if not chunk:
                continue
            total_bytes += len(chunk)
            if total_bytes > _UPLOAD_MAX_FILE_BYTES:
                raise HTTPException(status_code=413, detail="Uploaded file exceeds the 2 GB limit")
            await asyncio.to_thread(output.write, chunk)
        await asyncio.to_thread(_flush_and_close_upload, output)
        closed = True
        if total_bytes == 0:
            await asyncio.to_thread(temp_path.unlink, missing_ok=True)
            raise HTTPException(status_code=422, detail="Uploaded file is empty")
        await asyncio.to_thread(_finalize_upload_file, temp_path, target_path)
    except Exception:
        if not closed:
            await asyncio.to_thread(output.close)
        await asyncio.to_thread(temp_path.unlink, missing_ok=True)
        raise

    audit_action(request, session, "archive.upload")
    indexing_triggered = False
    if trigger_index:
        indexing_triggered = await maybe_start_auto_indexing(getattr(request.app.state, "digup", None))
    return {
        "uploaded": True,
        "target_folder": f"Uploads/{safe_folder}",
        "filename": target_path.name,
        "size": total_bytes,
        "indexing_triggered": indexing_triggered,
    }
