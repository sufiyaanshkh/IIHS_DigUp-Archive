"""Semantic search helpers for project-scoped and file-based ("Find Similar") search.

All DigUp index access is strictly read-only (``mode=ro`` with ``PRAGMA user_version == 5``)
and never modifies ``backend/engine/DigUp`` or its SQLite schema.
"""

from __future__ import annotations

import re
import sqlite3
from collections import Counter
from collections.abc import Sequence
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

from app.catalog.db import catalog_db_path, catalog_enabled

_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+", re.IGNORECASE)
_TOKEN_SPLIT_RE = re.compile(r"[\s_\-./\\|,;:()\[\]{}]+")
_CAMERA_PREFIX_RE = re.compile(
    r"^(?:img|dsc|dscn|dscf|vid|mov|mvi|pxl|dcim|dji|gopr|gx|gh|pano|sam|wa|screenshot|screen|clip|rec|aud|voice|scan|doc|file|copy)(?:[\s_\-]*\d.*)?$",
    re.IGNORECASE,
)
_LEADING_CAMERA_RE = re.compile(
    r"^(?:img|dsc|dscn|dscf|vid|mov|mvi|pxl|dcim|dji|gopr|gx|gh|pano|sam|wa|screenshot)[\s_\-]+\d+[\s_\-]*",
    re.IGNORECASE,
)
_PURE_DIGITS_RE = re.compile(r"^\d+$")
_YEAR_TOKEN_RE = re.compile(r"^(?:19|20)\d{2}$")
_PATH_LIKE_RE = re.compile(r"(?:[A-Za-z]:\\|/(?:Users|home|Volumes|var|tmp|opt|etc|mnt|private|srv)/)\S+")

_STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into",
    "is", "it", "of", "on", "or", "the", "to", "with", "all", "new", "old",
    "data", "media", "file", "files", "folder", "folders", "backup", "backups",
    "copy", "final", "raw", "edit", "edits", "edited", "footage", "video", "videos",
    "photo", "photos", "pic", "pics", "image", "images", "audio", "doc", "docs",
    "document", "documents", "project", "projects", "misc", "other", "general",
    "drive", "hdd", "ssd", "nas", "lab", "iihs", "archive", "part", "day",
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "sept",
    "oct", "nov", "dec", "january", "february", "march", "april", "june",
    "july", "august", "september", "october", "november", "december",
})


@dataclass(frozen=True)
class ProjectScope:
    project_slug: str
    project_name: str
    folder_names: list[str]


def _sqlite_ro_uri(path: Path) -> str:
    return f"file:{quote(str(path.resolve()), safe='/')}?mode=ro"


def _normalize_text(value: str) -> str:
    return _NON_ALNUM_RE.sub(" ", value.casefold()).strip()


def _meaningful_tokens(text: str, *, keep_years: bool = False) -> list[str]:
    normalized = _normalize_text(text)
    if not normalized:
        return []
    tokens: list[str] = []
    seen: set[str] = set()
    for token in normalized.split():
        if len(token) < 3:
            continue
        if _PURE_DIGITS_RE.match(token):
            if not (keep_years and _YEAR_TOKEN_RE.match(token)):
                continue
        if token in _STOPWORDS:
            continue
        if token not in seen:
            seen.add(token)
            tokens.append(token)
    return tokens


def resolve_project_scope(
    db_path: Path | str | None,
    project_slug: str,
) -> ProjectScope | None:
    """Resolve canonical project name and folder names from ``catalog.sqlite`` (read-only)."""
    if not catalog_enabled():
        return None
    slug = project_slug.strip().lower()
    if not slug:
        return None
    resolved_path = Path(db_path) if db_path is not None else catalog_db_path()
    if not resolved_path.is_file():
        return None

    try:
        with closing(sqlite3.connect(_sqlite_ro_uri(resolved_path), uri=True, timeout=2.0)) as conn:
            rows = conn.execute(
                "SELECT project_name, folder_name FROM drive_folders "
                "WHERE LOWER(project_slug) = ? ORDER BY id ASC",
                (slug,),
            ).fetchall()
    except sqlite3.Error:
        return None

    if not rows:
        return None

    name_counts: Counter[str] = Counter()
    first_order: dict[str, int] = {}
    folder_names: list[str] = []
    seen_folders: set[str] = set()

    for idx, (proj_name, folder_name) in enumerate(rows):
        if isinstance(proj_name, str):
            clean_name = proj_name.strip()
            if clean_name:
                name_counts[clean_name] += 1
                first_order.setdefault(clean_name, idx)
        if isinstance(folder_name, str):
            clean_folder = folder_name.strip()
            if clean_folder:
                key = clean_folder.casefold()
                if key not in seen_folders:
                    seen_folders.add(key)
                    folder_names.append(clean_folder)

    if name_counts:
        canonical_name = max(name_counts, key=lambda n: (name_counts[n], -first_order[n]))
    else:
        canonical_name = slug

    return ProjectScope(
        project_slug=slug,
        project_name=canonical_name,
        folder_names=folder_names,
    )


def build_project_query(
    project_name: str,
    folder_names: Sequence[str],
    *,
    max_chars: int = 160,
) -> str:
    """Build a semantic DigUp query from a project's canonical name and top folder keywords."""
    base = project_name.strip()
    parts: list[str] = [base] if base else []
    seen = set(_meaningful_tokens(base))

    token_freq: Counter[str] = Counter()
    token_first: dict[str, int] = {}
    pos = 0
    for folder in folder_names:
        for tok in _meaningful_tokens(folder):
            if tok in seen:
                continue
            token_freq[tok] += 1
            token_first.setdefault(tok, pos)
            pos += 1

    ranked = sorted(token_freq, key=lambda t: (-token_freq[t], token_first[t]))
    for tok in ranked[:8]:
        candidate = " ".join([*parts, tok])
        if len(candidate) > max_chars:
            break
        parts.append(tok)

    result = " ".join(parts).strip()
    return result[:max_chars].strip()


def _hit_haystack(hit: dict[str, Any], resolved_roots: Sequence[Path]) -> str:
    pieces: list[str] = []
    for key in ("folder", "name", "excerpt", "relative_path"):
        val = hit.get(key)
        if isinstance(val, str) and val.strip():
            pieces.append(val)
    raw_path = hit.get("path")
    if isinstance(raw_path, str) and raw_path.strip():
        path_obj = Path(raw_path)
        rel_str: str | None = None
        if resolved_roots:
            try:
                resolved = path_obj.resolve(strict=False)
            except OSError:
                resolved = path_obj
            for root in resolved_roots:
                try:
                    rel_str = resolved.relative_to(root).as_posix()
                    break
                except ValueError:
                    continue
        if rel_str:
            pieces.append(rel_str)
        else:
            if path_obj.parent.name:
                pieces.append(path_obj.parent.name)
            if path_obj.name:
                pieces.append(path_obj.name)
    return " ".join(pieces)


def filter_hits_for_project(
    hits: Sequence[dict[str, Any]],
    project_name: str,
    folder_names: Sequence[str],
    *,
    roots: Sequence[Path] = (),
) -> list[dict[str, Any]]:
    """Filter and prioritize search hits belonging to a catalog project."""
    if not hits:
        return []

    resolved_roots: list[Path] = []
    for root in roots:
        try:
            resolved_roots.append(root.resolve(strict=False))
        except OSError:
            resolved_roots.append(root)

    folder_phrases = [
        norm for name in folder_names
        if len(norm := _normalize_text(name)) >= 3
    ]
    project_phrase = _normalize_text(project_name)
    project_tokens = _meaningful_tokens(project_name)
    folder_tokens: list[str] = []
    seen_toks = set(project_tokens)
    for name in folder_names:
        for tok in _meaningful_tokens(name):
            if tok not in seen_toks:
                seen_toks.add(tok)
                folder_tokens.append(tok)

    scored: list[tuple[int, int, dict[str, Any]]] = []
    for idx, hit in enumerate(hits):
        haystack = _hit_haystack(hit, resolved_roots)
        norm_haystack = _normalize_text(haystack)
        if not norm_haystack:
            continue
        padded = f" {norm_haystack} "

        tier = 0
        if any(f" {phrase} " in padded or phrase in norm_haystack for phrase in folder_phrases):
            tier = 3
        elif len(project_phrase) >= 3 and (f" {project_phrase} " in padded or project_phrase in norm_haystack):
            tier = 2
        else:
            proj_matches = sum(1 for tok in project_tokens if f" {tok} " in padded)
            folder_matches = sum(1 for tok in folder_tokens if f" {tok} " in padded)
            if proj_matches >= 1 or folder_matches >= 2:
                tier = 2 if proj_matches >= 2 else 1
            elif folder_matches == 1 and not project_tokens:
                tier = 1
            elif folder_matches == 1 and len(folder_tokens) <= 3:
                tier = 1

        if tier > 0:
            scored.append((tier, idx, hit))

    scored.sort(key=lambda item: (-item[0], item[1]))
    return [item[2] for item in scored]


def _read_indexed_excerpts(index_dir: Path, file_path: Path) -> list[str]:
    """Read indexed text/caption/transcript excerpts from DigUp SQLite (strictly read-only, v5)."""
    db_file = index_dir / "index.sqlite"
    if not db_file.is_file():
        alt = index_dir / "index.db"
        if not alt.is_file():
            return []
        db_file = alt

    path_candidates = [str(file_path)]
    try:
        resolved_str = str(file_path.resolve(strict=False))
        if resolved_str != path_candidates[0]:
            path_candidates.append(resolved_str)
    except OSError:
        pass

    excerpts: list[str] = []
    try:
        with closing(sqlite3.connect(_sqlite_ro_uri(db_file), uri=True, timeout=2.0)) as conn:
            version_row = conn.execute("PRAGMA user_version").fetchone()
            if not version_row or int(version_row[0]) != 5:
                return []

            placeholders = ",".join("?" for _ in path_candidates)
            rows = conn.execute(
                f"SELECT s.excerpt FROM segments s "
                f"JOIN files f ON f.id = s.file "
                f"WHERE f.path IN ({placeholders}) "
                f"AND s.excerpt IS NOT NULL AND TRIM(s.excerpt) != '' "
                f"ORDER BY s.id ASC LIMIT 8",
                path_candidates,
            ).fetchall()
            for (text,) in rows:
                if isinstance(text, str) and text.strip():
                    excerpts.append(text.strip())

            if not excerpts:
                try:
                    fts_rows = conn.execute(
                        f"SELECT COALESCE(NULLIF(TRIM(fts.original), ''), fts.body) "
                        f"FROM fts "
                        f"JOIN segments s ON s.id = fts.rowid "
                        f"JOIN files f ON f.id = s.file "
                        f"WHERE f.path IN ({placeholders}) "
                        f"ORDER BY s.id ASC LIMIT 4",
                        path_candidates,
                    ).fetchall()
                    for (text,) in fts_rows:
                        if isinstance(text, str) and text.strip():
                            excerpts.append(text.strip())
                except sqlite3.Error:
                    pass
    except sqlite3.Error:
        return []

    return excerpts


def _sanitize_text(text: str, forbidden_paths: Sequence[str]) -> str:
    cleaned = text
    for forbidden in forbidden_paths:
        if forbidden and len(forbidden) > 1:
            cleaned = cleaned.replace(forbidden, " ")
    cleaned = _PATH_LIKE_RE.sub(" ", cleaned)
    return " ".join(cleaned.split()).strip()


def _clean_stem_tokens(stem: str) -> list[str]:
    trimmed = _LEADING_CAMERA_RE.sub("", stem.strip())
    raw_tokens = _TOKEN_SPLIT_RE.split(trimmed)
    terms: list[str] = []
    seen: set[str] = set()
    for raw in raw_tokens:
        tok = raw.strip()
        if not tok or len(tok) < 2:
            continue
        if _PURE_DIGITS_RE.match(tok):
            continue
        if _CAMERA_PREFIX_RE.match(tok):
            continue
        low = tok.casefold()
        if low in _STOPWORDS or low in seen:
            continue
        seen.add(low)
        terms.append(tok)
    return terms


def _safe_parent_folder_name(reference: Any) -> str | None:
    try:
        rel = reference.path.relative_to(reference.root)
    except (AttributeError, ValueError, TypeError):
        return None
    parent = rel.parent
    if str(parent) in ("", "."):
        return None
    name = parent.name.strip()
    if not name or "/" in name or "\\" in name:
        return None
    return name


def extract_file_semantic_terms(
    index_dir: Path,
    reference: Any,
    *,
    max_chars: int = 240,
) -> tuple[str, list[str]]:
    """Extract safe semantic query text and derived terms for a media handle.

    Combines read-only DigUp v5 indexed excerpts, hit excerpt, cleaned filename stem,
    and safe parent folder name without ever leaking absolute paths.
    """
    file_path = Path(reference.path)
    root_path = getattr(reference, "root", None)
    forbidden: list[str] = [str(file_path)]
    try:
        forbidden.append(str(file_path.resolve(strict=False)))
    except OSError:
        pass
    if root_path is not None:
        forbidden.append(str(root_path))
        try:
            forbidden.append(str(Path(root_path).resolve(strict=False)))
        except OSError:
            pass

    derived_terms: list[str] = []
    seen_terms: set[str] = set()
    query_parts: list[str] = []
    seen_parts: set[str] = set()

    def _add_term(term: str) -> None:
        safe = _sanitize_text(term, forbidden)
        if not safe:
            return
        key = safe.casefold()
        if key not in seen_terms:
            seen_terms.add(key)
            derived_terms.append(safe)

    def _add_query_piece(piece: str) -> None:
        safe = _sanitize_text(piece, forbidden)
        if not safe:
            return
        key = safe.casefold()
        if key not in seen_parts:
            seen_parts.add(key)
            query_parts.append(safe)

    # 1. Indexed excerpts/captions/transcripts from DigUp SQLite (read-only, v5)
    for excerpt in _read_indexed_excerpts(Path(index_dir), file_path):
        safe_excerpt = _sanitize_text(excerpt, forbidden)
        if safe_excerpt:
            snippet = safe_excerpt[:140].strip()
            _add_query_piece(snippet)
            _add_term(snippet)

    # 2. Excerpt attached to the MediaReference hit
    hit = getattr(reference, "hit", None) or {}
    hit_excerpt = hit.get("excerpt")
    if isinstance(hit_excerpt, str) and hit_excerpt.strip():
        safe_excerpt = _sanitize_text(hit_excerpt, forbidden)
        if safe_excerpt:
            snippet = safe_excerpt[:140].strip()
            _add_query_piece(snippet)
            _add_term(snippet)

    # 3. Safe filename stem tokens (camera prefixes & pure numbers stripped)
    stem_tokens = _clean_stem_tokens(file_path.stem)
    if stem_tokens:
        _add_query_piece(" ".join(stem_tokens))
        for tok in stem_tokens:
            _add_term(tok)

    # 4. Safe immediate parent folder name (never root or absolute path)
    parent_name = _safe_parent_folder_name(reference)
    if parent_name:
        parent_tokens = _clean_stem_tokens(parent_name)
        if parent_tokens:
            _add_query_piece(" ".join(parent_tokens))
            for tok in parent_tokens:
                _add_term(tok)
        else:
            _add_query_piece(parent_name)
            _add_term(parent_name)

    # Fallback if filename was purely numeric / camera-only and no excerpt or folder
    if not query_parts:
        fallback_stem = _sanitize_text(file_path.stem.replace("_", " ").replace("-", " "), forbidden)
        if fallback_stem:
            _add_query_piece(fallback_stem)
            _add_term(fallback_stem)
        else:
            kind = str(hit.get("kind") or "").strip()
            if kind:
                _add_query_piece(kind)
                _add_term(kind)

    combined = " ".join(query_parts).strip()
    if len(combined) > max_chars:
        truncated = combined[:max_chars].rsplit(" ", 1)[0].strip()
        combined = truncated or combined[:max_chars].strip()

    return combined, derived_terms[:20]
