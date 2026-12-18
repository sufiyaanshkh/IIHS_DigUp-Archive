from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Awaitable, Callable
from pathlib import Path

from app.core.engine_config import EngineSettings
from app.engine.supervisor import DigUpConflict
from app.indexing.owner import GuardedIndexOwner, guarded_indexing_enabled

logger = logging.getLogger(__name__)


def auto_index_poll_seconds() -> int:
    raw = os.getenv("IIHS_AUTO_INDEX_POLL_SECONDS", "30").strip()
    try:
        value = int(raw)
    except ValueError:
        return 30
    return max(0, value)


async def maybe_start_auto_indexing(digup) -> bool:
    """Start guarded indexing if enabled and idle; never raises if already running."""
    if not guarded_indexing_enabled():
        return False
    if digup is None or not hasattr(digup, "index_job"):
        return False
    try:
        await digup.index_job.start()
        return True
    except DigUpConflict:
        return False
    except Exception:
        logger.exception("Automatic indexing trigger failed")
        return False


_IGNORED_WATCH_EXTENSIONS = {
    "tmp", "temp", "part", "crdownload", "download", "lock", "lck",
    "sqlite", "sqlite-wal", "sqlite-shm", "wal", "shm", "log", "pyc", "pyo",
}
_IGNORED_WATCH_DIRS = {"node_modules", "__pycache__", ".git", ".venv", ".next"}


def _root_fingerprint(
    root: Path,
    excluded: set[Path],
    excluded_extensions: set[str] | None = None,
) -> tuple[int, int, int] | None:
    """Return (file_count, dir_count, max_file_mtime_ns) for an online root, or None if offline.

    Deliberately ignores directory mtimes so macOS .DS_Store / Spotlight metadata touches
    never trigger false re-indexing loops.
    """
    if not root.exists() or not root.is_dir():
        return None
    ignored_exts = _IGNORED_WATCH_EXTENSIONS | (excluded_extensions or set())
    file_count = 0
    dir_count = 0
    max_file_mtime_ns = 0
    try:
        for dirpath, dirnames, filenames in os.walk(root):
            kept: list[str] = []
            for dname in dirnames:
                if (
                    dname.startswith(".")
                    or dname in GuardedIndexOwner.IGNORED_SYSTEM_DIRS
                    or dname in _IGNORED_WATCH_DIRS
                ):
                    continue
                sub = Path(dirpath) / dname
                try:
                    if sub.resolve() in excluded:
                        continue
                    dir_count += 1
                    kept.append(dname)
                except OSError:
                    continue
            dirnames[:] = kept
            for fname in filenames:
                if fname.startswith("."):
                    continue
                fpath = Path(dirpath) / fname
                ext = fpath.suffix.casefold().lstrip(".")
                if ext in ignored_exts:
                    continue
                try:
                    st = fpath.stat()
                    file_count += 1
                    if st.st_mtime_ns > max_file_mtime_ns:
                        max_file_mtime_ns = st.st_mtime_ns
                except OSError:
                    continue
    except OSError:
        return None
    return (file_count, dir_count, max_file_mtime_ns)


class FolderWatcher:
    """Cross-platform polling watcher for configured archive roots.

    Works consistently on macOS, Windows local drives, external SSDs, and SMB shares
    without extra dependencies. Skips offline/unplugged drives safely.
    """

    def __init__(
        self,
        get_settings: Callable[[], EngineSettings],
        trigger_sync: Callable[[], Awaitable[object]],
        on_roots_reconnected: Callable[[], Awaitable[object]] | None = None,
    ) -> None:
        self._get_settings = get_settings
        self._trigger_sync = trigger_sync
        self._on_roots_reconnected = on_roots_reconnected
        self._fingerprints: dict[Path, tuple[int, int, int]] = {}
        self._initialized = False

    def _scan_all(self) -> dict[Path, tuple[int, int, int]]:
        settings = self._get_settings()
        excluded = {p.resolve() for p in settings.excluded_folders}
        excluded_exts = {ext.casefold().lstrip(".") for ext in settings.excluded_extensions}
        current: dict[Path, tuple[int, int, int]] = {}
        for root in settings.roots:
            fp = _root_fingerprint(root, excluded, excluded_exts)
            if fp is not None:
                current[root] = fp
        return current

    async def poll_once(self) -> bool:
        current = await asyncio.to_thread(self._scan_all)
        if not self._initialized:
            self._fingerprints = current
            self._initialized = True
            return False

        reconnected = [root for root in current if root not in self._fingerprints]
        changed = bool(reconnected)
        for root, fp in current.items():
            prev = self._fingerprints.get(root)
            if prev is not None and prev != fp:
                changed = True
        self._fingerprints = dict(current)

        if changed:
            await self._trigger_sync()
        if reconnected and self._on_roots_reconnected is not None:
            await self._on_roots_reconnected()
        return changed
