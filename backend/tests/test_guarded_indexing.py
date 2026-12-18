from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

from app.core.engine_config import EngineSettings
from app.indexing.owner import (
    GuardedIndexOwner,
    IndexOwnerLockError,
    IndexPreflightError,
)


def _create_v5_index(path: Path, file_count: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path)
    try:
        conn.execute("PRAGMA user_version = 5")
        conn.execute(
            "CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'done')"
        )
        conn.executemany(
            "INSERT INTO files(path, state) VALUES(?, 'done')",
            [(f"/archive/file_{i}.jpg",) for i in range(file_count)],
        )
        conn.commit()
    finally:
        conn.close()


def _count_files(path: Path) -> int:
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return int(conn.execute("SELECT COUNT(*) FROM files").fetchone()[0])
    finally:
        conn.close()


class GuardedIndexingOwnerTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp / "archive"
        self.root.mkdir()
        (self.root / "sample.jpg").write_bytes(b"img")
        self.index_dir = self.tmp / "index"
        self.index_path = self.index_dir / "index.sqlite"
        _create_v5_index(self.index_path, 100)
        self.snapshot_dir = self.tmp / "snapshots"
        self.lock_path = self.tmp / "index.owner.lock"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _make_fake_digup(self, script_body: str) -> Path:
        script = self.tmp / "fake_digup.py"
        script.write_text(f"#!{sys.executable}\n{script_body}\n", encoding="utf-8")
        script.chmod(0o755)
        return script

    def _settings(self, executable: Path, roots: tuple[Path, ...] | None = None) -> EngineSettings:
        return EngineSettings(
            executable=executable,
            index_dir=self.index_dir,
            model_dir=self.tmp / "models",
            roots=roots if roots is not None else (self.root,),
        )

    def test_lock_refuses_second_owner(self) -> None:
        fake = self._make_fake_digup("import sys; print('{\"event\":\"idle\",\"files\":100}')")
        owner1 = GuardedIndexOwner(
            self._settings(fake),
            lock_path=self.lock_path,
            snapshot_dir=self.snapshot_dir,
        )
        owner2 = GuardedIndexOwner(
            self._settings(fake),
            lock_path=self.lock_path,
            snapshot_dir=self.snapshot_dir,
        )
        with owner1.acquire_lock():
            with self.assertRaises(IndexOwnerLockError):
                with owner2.acquire_lock():
                    pass

    def test_preflight_blocks_missing_root(self) -> None:
        fake = self._make_fake_digup("raise SystemExit(0)")
        missing = self.tmp / "missing_drive"
        owner = GuardedIndexOwner(
            self._settings(fake, roots=(missing,)),
            lock_path=self.lock_path,
            snapshot_dir=self.snapshot_dir,
        )
        with self.assertRaises(IndexPreflightError):
            owner.preflight()

    def test_preflight_skips_hidden_and_os_system_dirs(self) -> None:
        fake = self._make_fake_digup("raise SystemExit(0)")
        for sys_dir in (".Spotlight-V100", ".Trashes", "$RECYCLE.BIN"):
            d = self.root / sys_dir
            d.mkdir(exist_ok=True)
            d.chmod(0o000)
        try:
            owner = GuardedIndexOwner(
                self._settings(fake),
                lock_path=self.lock_path,
                snapshot_dir=self.snapshot_dir,
            )
            owner.preflight()  # Should not raise on OS hidden/system dirs
        finally:
            for sys_dir in (".Spotlight-V100", ".Trashes", "$RECYCLE.BIN"):
                (self.root / sys_dir).chmod(0o755)

    def test_snapshot_keeps_last_three(self) -> None:
        fake = self._make_fake_digup("raise SystemExit(0)")
        owner = GuardedIndexOwner(
            self._settings(fake),
            lock_path=self.lock_path,
            snapshot_dir=self.snapshot_dir,
        )
        for _ in range(5):
            owner.create_snapshot()
        snaps = sorted(self.snapshot_dir.glob("index-*.sqlite"))
        self.assertEqual(len(snaps), 3)

    def test_post_run_guard_restores_snapshot_on_over_5_percent_loss(self) -> None:
        # Fake index-service deletes 20 of 100 rows (>5% loss!) and exits 0
        fake = self._make_fake_digup(
            f"""
import json, sqlite3, sys
assert "--prune" not in sys.argv
conn = sqlite3.connect({str(self.index_path)!r})
conn.execute("DELETE FROM files WHERE id <= 20")
conn.commit()
conn.close()
print(json.dumps({{"event": "idle", "files": 80}}), flush=True)
"""
        )
        reload_cb = AsyncMock()
        owner = GuardedIndexOwner(
            self._settings(fake),
            lock_path=self.lock_path,
            snapshot_dir=self.snapshot_dir,
            after_sync=reload_cb,
        )
        result = asyncio.run(owner.run_sync())
        self.assertEqual(result["state"], "NEEDS_REVIEW")
        self.assertEqual(_count_files(self.index_path), 100)
        reload_cb.assert_not_awaited()

    def test_exit_75_restarts_and_records_failed_file(self) -> None:
        marker = self.tmp / "run_count.txt"
        fake = self._make_fake_digup(
            f"""
import json, pathlib, sys
assert "--prune" not in sys.argv
m = pathlib.Path({str(marker)!r})
count = int(m.read_text()) if m.exists() else 0
m.write_text(str(count + 1))
if count == 0:
    print(json.dumps({{"event": "file", "path": "/archive/corrupt.mov", "state": "failed", "note": "watchdog timeout"}}), flush=True)
    raise SystemExit(75)
print(json.dumps({{"event": "idle", "files": 100}}), flush=True)
"""
        )
        reload_cb = AsyncMock()
        owner = GuardedIndexOwner(
            self._settings(fake),
            lock_path=self.lock_path,
            snapshot_dir=self.snapshot_dir,
            after_sync=reload_cb,
        )
        result = asyncio.run(owner.run_sync())
        self.assertEqual(result["state"], "completed")
        self.assertEqual(int(marker.read_text()), 2)
        self.assertTrue(any(item["name"] == "corrupt.mov" for item in result["failed_files"]))
        reload_cb.assert_awaited_once()

    def test_heavy_stderr_does_not_deadlock_index_service(self) -> None:
        # Writing >128KB to stderr would deadlock if stderr pipe is not drained concurrently.
        fake = self._make_fake_digup(
            """
import json, sys
sys.stderr.write("x" * (200 * 1024))
sys.stderr.flush()
print(json.dumps({"event": "idle", "files": 100}), flush=True)
"""
        )
        owner = GuardedIndexOwner(
            self._settings(fake),
            lock_path=self.lock_path,
            snapshot_dir=self.snapshot_dir,
        )
        result = asyncio.run(asyncio.wait_for(owner.run_sync(), timeout=5))
        self.assertEqual(result["state"], "completed")


if __name__ == "__main__":
    unittest.main()
