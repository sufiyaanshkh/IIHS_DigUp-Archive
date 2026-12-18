from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import sqlite3
import time
from collections.abc import Awaitable, Callable, Iterator
from pathlib import Path
from typing import Any
from urllib.parse import quote

from app.core.engine_config import PROJECT_ROOT, EngineSettings

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None  # type: ignore[assignment]

try:
    import msvcrt
except ImportError:  # POSIX
    msvcrt = None  # type: ignore[assignment]


class IndexOwnerLockError(RuntimeError):
    """Raised when another indexing owner already holds the lock."""


class IndexPreflightError(RuntimeError):
    """Raised when one or more configured roots or subtrees are unreadable."""


class IndexSnapshotError(RuntimeError):
    """Raised when an index snapshot cannot be safely created."""


def guarded_indexing_enabled() -> bool:
    return os.getenv("IIHS_GUARDED_INDEXING_ENABLED", "false").strip().lower() in {"1", "true", "yes", "on"}


def _sqlite_ro_uri(path: Path) -> str:
    return f"file:{quote(str(path.resolve()), safe='/')}?mode=ro"


def _read_index_file_count(index_path: Path) -> int | None:
    if not index_path.is_file():
        return None
    conn = sqlite3.connect(_sqlite_ro_uri(index_path), uri=True)
    try:
        version = int(conn.execute("PRAGMA user_version").fetchone()[0])
        if version != 5:
            raise IndexSnapshotError(f"Unsupported DigUp index schema version: {version} (expected 5)")
        row = conn.execute("SELECT COUNT(*) FROM files").fetchone()
        return int(row[0]) if row else 0
    finally:
        conn.close()


def _sqlite_backup(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".tmp")
    src_conn: sqlite3.Connection | None = None
    dst_conn: sqlite3.Connection | None = None
    try:
        src_conn = sqlite3.connect(_sqlite_ro_uri(src), uri=True)
        version = int(src_conn.execute("PRAGMA user_version").fetchone()[0])
        if version != 5:
            raise IndexSnapshotError(f"Unsupported DigUp index schema version: {version} (expected 5)")
        dst_conn = sqlite3.connect(tmp)
        src_conn.backup(dst_conn)
    except Exception:
        if dst_conn is not None:
            dst_conn.close()
            dst_conn = None
        tmp.unlink(missing_ok=True)
        raise
    finally:
        if dst_conn is not None:
            dst_conn.close()
        if src_conn is not None:
            src_conn.close()
    try:
        os.replace(tmp, dst)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def _sqlite_restore(snapshot: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(target.suffix + ".restore.tmp")
    src_conn: sqlite3.Connection | None = None
    dst_conn: sqlite3.Connection | None = None
    try:
        src_conn = sqlite3.connect(_sqlite_ro_uri(snapshot), uri=True)
        dst_conn = sqlite3.connect(tmp)
        src_conn.backup(dst_conn)
    except Exception:
        if dst_conn is not None:
            dst_conn.close()
            dst_conn = None
        tmp.unlink(missing_ok=True)
        raise
    finally:
        if dst_conn is not None:
            dst_conn.close()
        if src_conn is not None:
            src_conn.close()
    for suffix in ("-wal", "-shm"):
        sidecar = Path(str(target) + suffix)
        sidecar.unlink(missing_ok=True)
    try:
        os.replace(tmp, target)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


class GuardedIndexOwner:
    """Single-writer guarded owner for `digup index-service` (Epic 7-lite)."""

    MAX_SNAPSHOTS = 3
    MAX_LOSS_RATIO = 0.05
    MAX_WATCHDOG_RESTARTS = 5

    def __init__(
        self,
        settings: EngineSettings,
        *,
        lock_path: Path | None = None,
        snapshot_dir: Path | None = None,
        after_sync: Callable[[], Awaitable[None]] | None = None,
        on_rollback: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        self.settings = settings
        self.lock_path = lock_path or (PROJECT_ROOT / "var" / "index.owner.lock")
        self.snapshot_dir = snapshot_dir or (PROJECT_ROOT / "var" / "index_snapshots")
        self.after_sync = after_sync
        self.on_rollback = on_rollback
        self._process: asyncio.subprocess.Process | None = None
        self._stop_requested = False

    @contextlib.contextmanager
    def acquire_lock(self) -> Iterator[None]:
        self.lock_path.parent.mkdir(parents=True, exist_ok=True)
        fh = open(self.lock_path, "a+", encoding="utf-8")
        try:
            if fcntl is not None:
                try:
                    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError as exc:
                    raise IndexOwnerLockError("Another indexing job is already running") from exc
            elif msvcrt is not None:
                try:
                    msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                except OSError as exc:
                    raise IndexOwnerLockError("Another indexing job is already running") from exc
            fh.seek(0)
            fh.truncate()
            fh.write(f"{os.getpid()}\n")
            fh.flush()
            yield
        finally:
            try:
                if fcntl is not None:
                    fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
                elif msvcrt is not None:
                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            except OSError:
                pass
            fh.close()

    IGNORED_SYSTEM_DIRS = frozenset({
        "$RECYCLE.BIN",
        "System Volume Information",
        "RECYCLER",
    })

    def preflight(self) -> None:
        if not self.settings.roots:
            raise IndexPreflightError("No archive folders are configured")
        excluded = {p.resolve() for p in self.settings.excluded_folders}
        unreadable: list[str] = []
        for root in self.settings.roots:
            if not root.exists() or not root.is_dir():
                unreadable.append(root.name or "configured root")
                continue
            try:
                for dirpath, dirnames, _filenames in os.walk(root):
                    # Skip hidden OS/metadata directories (e.g. .Spotlight-V100, .Trashes)
                    # and configured excluded folders so external SSD roots work cleanly.
                    kept: list[str] = []
                    for dname in dirnames:
                        if dname.startswith(".") or dname in self.IGNORED_SYSTEM_DIRS:
                            continue
                        sub = Path(dirpath) / dname
                        try:
                            if sub.resolve() in excluded:
                                continue
                            os.listdir(sub)
                            kept.append(dname)
                        except OSError:
                            unreadable.append(dname)
                    dirnames[:] = kept
            except OSError:
                unreadable.append(root.name or "configured root")
        if unreadable:
            sample = ", ".join(unreadable[:5])
            raise IndexPreflightError(f"Unreadable folder(s) blocked indexing: {sample}")

    def create_snapshot(self) -> dict[str, Path]:
        self.snapshot_dir.mkdir(parents=True, exist_ok=True)
        stamp = f"{int(time.time() * 1_000_000)}"
        created: dict[str, Path] = {}
        for name in ("index.sqlite", "code.sqlite"):
            src = self.settings.index_dir / name
            if not src.is_file():
                continue
            size = src.stat().st_size
            free = shutil.disk_usage(self.snapshot_dir).free
            required = int(size * 1.2) + 1024 * 1024
            if free < required:
                raise IndexSnapshotError("Not enough free disk space for a safe pre-index snapshot")
            stem = name.replace(".sqlite", "")
            dst = self.snapshot_dir / f"{stem}-{stamp}.sqlite"
            _sqlite_backup(src, dst)
            created[name] = dst
            existing = sorted(self.snapshot_dir.glob(f"{stem}-*.sqlite"))
            for old in existing[: max(0, len(existing) - self.MAX_SNAPSHOTS)]:
                old.unlink(missing_ok=True)
        return created

    def _build_command(self) -> list[str]:
        # Match DigUp's exact index-service flags; NEVER pass --prune; argument array only.
        args = [
            str(self.settings.executable),
            "index-service",
            "--index",
            str(self.settings.index_dir),
            "--backfill",
            "--linger",
            "0",
        ]
        for folder in self.settings.excluded_folders:
            args.extend(["--exclude", str(folder)])
        for ext in self.settings.excluded_extensions:
            args.extend(["--exclude-ext", ext])
        for folder in self.settings.code_roots:
            args.extend(["--code-root", str(folder)])
        for folder in self.settings.code_excluded_folders:
            args.extend(["--code-exclude", str(folder)])
        args.extend(str(root) for root in self.settings.roots)
        return args

    async def stop(self) -> None:
        self._stop_requested = True
        proc = self._process
        if proc is not None and proc.returncode is None and proc.stdin is not None:
            try:
                proc.stdin.write(b"stop\n")
                await proc.stdin.drain()
            except OSError:
                pass

    async def set_backfill(self, enabled: bool) -> bool:
        proc = self._process
        if proc is None or proc.returncode is not None or proc.stdin is None:
            return False
        proc.stdin.write(b"backfill on\n" if enabled else b"backfill off\n")
        await proc.stdin.drain()
        return True

    def terminate(self) -> None:
        proc = self._process
        if proc is not None and proc.returncode is None:
            try:
                proc.terminate()
            except ProcessLookupError:
                pass

    def kill(self) -> None:
        proc = self._process
        if proc is not None and proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass

    async def run_sync(
        self,
        *,
        on_event: Callable[[dict[str, Any]], None] | None = None,
    ) -> dict[str, Any]:
        self._stop_requested = False
        failed_files: list[dict[str, Any]] = []
        missing_or_unreadable_seen = False

        with self.acquire_lock():
            self.preflight()
            index_path = self.settings.index_dir / "index.sqlite"
            before_count = _read_index_file_count(index_path)
            snapshots = self.create_snapshot()

            restarts = 0
            while True:
                cmd = self._build_command()
                proc = await asyncio.create_subprocess_exec(
                    *cmd,
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    limit=10 * 1024 * 1024,
                    env=self.settings.process_environment(),
                )
                self._process = proc

                async def _drain_stderr() -> None:
                    if proc.stderr is None:
                        return
                    async for _ in proc.stderr:
                        continue

                stderr_task = asyncio.create_task(_drain_stderr())
                assert proc.stdout is not None
                try:
                    async for raw_line in proc.stdout:
                        line = raw_line.decode("utf-8", errors="replace").strip()
                        if not line:
                            continue
                        try:
                            event = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if on_event is not None:
                            on_event(event)
                        ev_type = event.get("event")
                        if ev_type == "file" and event.get("state") in {"failed", "error"}:
                            from app.engine.supervisor import _safe_event_text

                            failed_files.append(
                                {
                                    "name": Path(str(event.get("path", ""))).name or "unknown",
                                    "note": _safe_event_text(
                                        str(event.get("note", "failed")),
                                        self.settings,
                                    ),
                                }
                            )
                        if ev_type in {"missing", "unreadable"} or (
                            ev_type == "error" and "unreadable" in str(event.get("message", "")).lower()
                        ):
                            missing_or_unreadable_seen = True
                finally:
                    rc = await proc.wait()
                    await stderr_task
                    self._process = None
                if rc == 75 and not self._stop_requested and restarts < self.MAX_WATCHDOG_RESTARTS:
                    restarts += 1
                    continue
                if rc not in (0, None) and not self._stop_requested:
                    return {
                        "state": "failed",
                        "error": f"Indexing exited with code {rc}",
                        "failed_files": failed_files,
                    }
                break

            after_count = _read_index_file_count(index_path)
            loss_exceeded = (
                before_count is not None
                and before_count > 0
                and after_count is not None
                and ((before_count - after_count) / before_count) > self.MAX_LOSS_RATIO
            )
            if loss_exceeded or missing_or_unreadable_seen:
                for name, snap in snapshots.items():
                    _sqlite_restore(snap, self.settings.index_dir / name)
                rollback_result = {
                    "state": "NEEDS_REVIEW",
                    "error": "Safety guard restored the previous index snapshot because more than 5% of files disappeared or a folder became unreadable.",
                    "before_count": before_count,
                    "after_count": after_count,
                    "failed_files": failed_files,
                }
                if self.on_rollback is not None:
                    await self.on_rollback()
                return rollback_result

        if self.after_sync is not None and not self._stop_requested:
            await self.after_sync()

        return {
            "state": "stopped" if self._stop_requested else "completed",
            "before_count": before_count,
            "after_count": after_count,
            "failed_files": failed_files,
        }
