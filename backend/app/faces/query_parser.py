from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class HybridPeopleQuery:
    people_ids: tuple[str, ...]
    matched_names: tuple[str, ...]
    scene_query: str


_CONNECTORS = re.compile(r"^(?:in|at|on|with|of|from|and|for|by|near|during)\b[\s,:-]*", re.IGNORECASE)
_TRAILING_CONNECTORS = re.compile(r"[\s,:-]*\b(?:in|at|on|with|of|from|and|for|by)$", re.IGNORECASE)
_WHITESPACE = re.compile(r"\s+")


def parse_hybrid_people_query(
    query: str,
    people: Iterable[dict[str, str]],
) -> HybridPeopleQuery:
    """Extract enrolled employee names from a natural-language query for Hybrid + People search.

    Longest names match first on whole-word boundaries (case-insensitive) so multi-word
    names win over first names and short names never match inside unrelated words.
    """
    text = query.strip()
    if not text:
        return HybridPeopleQuery((), (), "")

    candidates: list[tuple[str, str]] = []
    for item in people:
        pid = str(item.get("id", "")).strip()
        name = str(item.get("display_name", "")).strip()
        if pid and len(name) >= 2:
            candidates.append((pid, name))

    # Longest names first so "Mohammed Ali" matches before "Mohammed"
    candidates.sort(key=lambda pair: len(pair[1]), reverse=True)

    matched_ids: list[str] = []
    matched_names: list[str] = []
    remaining = text

    for pid, name in candidates:
        pattern = re.compile(rf"(?<!\w){re.escape(name)}(?!\w)", re.IGNORECASE)
        if pattern.search(remaining):
            if pid not in matched_ids:
                matched_ids.append(pid)
                matched_names.append(name)
            remaining = pattern.sub(" ", remaining)

    remaining = _WHITESPACE.sub(" ", remaining).strip(" ,:-")
    if matched_ids and remaining:
        remaining = _CONNECTORS.sub("", remaining).strip(" ,:-")
        remaining = _TRAILING_CONNECTORS.sub("", remaining).strip(" ,:-")
        remaining = _WHITESPACE.sub(" ", remaining).strip()

    return HybridPeopleQuery(
        people_ids=tuple(matched_ids),
        matched_names=tuple(matched_names),
        scene_query=remaining,
    )
