from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class HybridPeopleQuery:
    people_ids: tuple[str, ...]
    matched_names: tuple[str, ...]
    scene_query: str


_CONNECTORS = re.compile(r"^(?:in|at|on|with|of|from|and|for|by|near|during)\b[\s,:\-_]*", re.IGNORECASE)
_TRAILING_CONNECTORS = re.compile(r"[\s,:\-_]*\b(?:in|at|on|with|of|from|and|for|by)$", re.IGNORECASE)
_WHITESPACE = re.compile(r"\s+")


def parse_hybrid_people_query(
    query: str,
    people: Iterable[dict[str, str]],
) -> HybridPeopleQuery:
    """Extract enrolled employee names from a natural-language query for Hybrid + People search.

    Longest full names match first on alphanumeric boundaries (case-insensitive) so multi-word
    names win over first names and short names never match inside unrelated words. Unique first
    names (length >= 3) are also matched if not already matched by full name.
    """
    text = query.strip()
    if not text:
        return HybridPeopleQuery((), (), "")

    candidates: list[tuple[str, str]] = []
    first_name_counts: dict[str, int] = {}
    for item in people:
        pid = str(item.get("id", "")).strip()
        name = str(item.get("display_name", "")).strip()
        if pid and len(name) >= 2:
            candidates.append((pid, name))
            parts = name.split()
            if len(parts) > 1 and len(parts[0]) >= 3:
                key = parts[0].casefold()
                first_name_counts[key] = first_name_counts.get(key, 0) + 1

    # Longest names first so "Mohammed Ali" matches before "Mohammed"
    candidates.sort(key=lambda pair: len(pair[1]), reverse=True)

    matched_ids: list[str] = []
    matched_names: list[str] = []
    remaining = text

    for pid, name in candidates:
        pattern = re.compile(rf"(?<![A-Za-z0-9]){re.escape(name)}(?![A-Za-z0-9])", re.IGNORECASE)
        if pattern.search(remaining):
            if pid not in matched_ids:
                matched_ids.append(pid)
                matched_names.append(name)
            remaining = pattern.sub(" ", remaining)

    # Also match unique first names (e.g. "Priya" for "Priya Nair" when no other Priya exists)
    for pid, name in candidates:
        if pid in matched_ids:
            continue
        parts = name.split()
        if len(parts) <= 1 or len(parts[0]) < 3:
            continue
        first = parts[0]
        if first_name_counts.get(first.casefold(), 0) != 1:
            continue
        if any(other_name.casefold() == first.casefold() for _, other_name in candidates):
            continue
        pattern = re.compile(rf"(?<![A-Za-z0-9]){re.escape(first)}(?![A-Za-z0-9])", re.IGNORECASE)
        if pattern.search(remaining):
            matched_ids.append(pid)
            matched_names.append(name)
            remaining = pattern.sub(" ", remaining)

    remaining = _WHITESPACE.sub(" ", remaining).strip(" ,:-_")
    if matched_ids and remaining:
        remaining = _CONNECTORS.sub("", remaining).strip(" ,:-_")
        remaining = _TRAILING_CONNECTORS.sub("", remaining).strip(" ,:-_")
        remaining = _WHITESPACE.sub(" ", remaining).strip(" ,:-_")

    return HybridPeopleQuery(
        people_ids=tuple(matched_ids),
        matched_names=tuple(matched_names),
        scene_query=remaining,
    )
