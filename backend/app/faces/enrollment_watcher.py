from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Awaitable, Callable
from pathlib import Path

logger = logging.getLogger(__name__)

_IGNORED_DIRS = frozenset({"$RECYCLE.BIN", "System Volume Information", "RECYCLER"})


def _subfolder_fingerprint(folder: Path) -> tuple[int, int] | None:
    """Return (file_count, max_mtime_ns) for one employee subfolder, or None if unreadable."""
    if not folder.exists() or not folder.is_dir() or folder.is_symlink():
        return None
    file_count = 0
    max_mtime_ns = 0
    try:
        max_mtime_ns = folder.stat().st_mtime_ns
        with os.scandir(folder) as entries:
            for entry in entries:
                if entry.name.startswith("."):
                    continue
                try:
                    if entry.is_file(follow_symlinks=False):
                        st = entry.stat(follow_symlinks=False)
                        file_count += 1
                        if st.st_mtime_ns > max_mtime_ns:
                            max_mtime_ns = st.st_mtime_ns
                except OSError:
                    continue
    except OSError:
        return None
    return (file_count, max_mtime_ns)


class EnrollmentWatcher:
    """Watches an employee profile root directory and triggers enrollment ONLY for new/changed subfolders."""

    def __init__(
        self,
        get_root: Callable[[], Path | None],
        on_changed: Callable[[list[Path]], Awaitable[object]],
    ) -> None:
        self._get_root = get_root
        self._on_changed = on_changed
        self._fingerprints: dict[Path, tuple[int, int]] = {}
        self._initialized = False

    def _scan_subfolders(self) -> dict[Path, tuple[int, int]]:
        root = self._get_root()
        if root is None or not root.exists() or not root.is_dir():
            return {}
        result: dict[Path, tuple[int, int]] = {}
        try:
            with os.scandir(root) as entries:
                ordered = sorted(entries, key=lambda e: e.name.casefold())
            for entry in ordered:
                if entry.name.startswith(".") or entry.name in _IGNORED_DIRS:
                    continue
                if entry.is_dir(follow_symlinks=False):
                    sub = Path(entry.path)
                    fp = _subfolder_fingerprint(sub)
                    if fp is not None:
                        result[sub] = fp
        except OSError:
            return {}
        return result

    async def poll_once(self) -> list[Path]:
        current = await asyncio.to_thread(self._scan_subfolders)
        if not self._initialized:
            self._fingerprints = current
            self._initialized = True
            return []

        changed: list[Path] = []
        for sub, fp in current.items():
            prev = self._fingerprints.get(sub)
            if prev is None or prev != fp:
                changed.append(sub)
            self._fingerprints[sub] = fp

        if changed:
            await self._on_changed(changed)
        return changed
