from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from app.core.engine_config import EngineSettings
from app.engine.supervisor import DigUpConflict
from app.indexing.watcher import FolderWatcher, maybe_start_auto_indexing


class AutoIndexingTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp / "archive"
        self.root.mkdir()
        (self.root / "initial.jpg").write_bytes(b"img1")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _settings(self, roots: tuple[Path, ...] | None = None, excluded: tuple[Path, ...] = ()) -> EngineSettings:
        return EngineSettings(
            executable=Path("/nonexistent/digup"),
            index_dir=self.tmp / "index",
            model_dir=self.tmp / "models",
            roots=roots if roots is not None else (self.root,),
            excluded_folders=excluded,
        )

    def test_watcher_triggers_sync_on_new_file_and_subfolder(self) -> None:
        trigger = AsyncMock()
        watcher = FolderWatcher(lambda: self._settings(), trigger)

        # First poll establishes baseline — no sync triggered yet
        asyncio.run(watcher.poll_once())
        trigger.assert_not_awaited()

        # No changes — still no sync
        asyncio.run(watcher.poll_once())
        trigger.assert_not_awaited()

        # Insert a new file -> triggers sync
        (self.root / "new_photo.jpg").write_bytes(b"img2")
        asyncio.run(watcher.poll_once())
        self.assertEqual(trigger.await_count, 1)

        # Insert a new subfolder with a file -> triggers sync again
        sub = self.root / "event_2026"
        sub.mkdir()
        (sub / "panel.mp4").write_bytes(b"vid")
        asyncio.run(watcher.poll_once())
        self.assertEqual(trigger.await_count, 2)

    def test_watcher_skips_offline_drive_safely(self) -> None:
        trigger = AsyncMock()
        offline_root = self.tmp / "unplugged_ssd"
        watcher = FolderWatcher(lambda: self._settings(roots=(offline_root,)), trigger)
        asyncio.run(watcher.poll_once())
        asyncio.run(watcher.poll_once())
        trigger.assert_not_awaited()

    def test_watcher_ignores_hidden_and_excluded_folders(self) -> None:
        excluded_dir = self.root / "private_tmp"
        excluded_dir.mkdir()
        hidden_dir = self.root / ".Spotlight-V100"
        hidden_dir.mkdir()
        trigger = AsyncMock()
        watcher = FolderWatcher(lambda: self._settings(excluded=(excluded_dir,)), trigger)

        asyncio.run(watcher.poll_once())
        (excluded_dir / "ignored.jpg").write_bytes(b"x")
        (hidden_dir / "store.db").write_bytes(b"y")
        asyncio.run(watcher.poll_once())
        trigger.assert_not_awaited()

    def test_maybe_start_auto_indexing_respects_flag_and_ignores_conflict(self) -> None:
        digup = MagicMock()
        digup.index_job.start = AsyncMock()

        with patch.dict(os.environ, {"IIHS_GUARDED_INDEXING_ENABLED": "false"}, clear=False):
            started = asyncio.run(maybe_start_auto_indexing(digup))
            self.assertFalse(started)
            digup.index_job.start.assert_not_awaited()

        with patch.dict(os.environ, {"IIHS_GUARDED_INDEXING_ENABLED": "true"}, clear=False):
            started = asyncio.run(maybe_start_auto_indexing(digup))
            self.assertTrue(started)
            digup.index_job.start.assert_awaited_once()

            # Already running -> DigUpConflict is swallowed cleanly
            digup.index_job.start = AsyncMock(side_effect=DigUpConflict("already running"))
            started_again = asyncio.run(maybe_start_auto_indexing(digup))
            self.assertFalse(started_again)

    def test_watcher_ignores_ds_store_and_temp_files_without_false_reindexing(self) -> None:
        trigger = AsyncMock()
        watcher = FolderWatcher(lambda: self._settings(), trigger)
        asyncio.run(watcher.poll_once())

        # Writing .DS_Store and .tmp bumps directory mtime on macOS, but must NOT trigger indexing
        (self.root / ".DS_Store").write_bytes(b"finder-metadata")
        (self.root / "cache.sqlite-wal").write_bytes(b"wal")
        (self.root / "download.tmp").write_bytes(b"partial")
        self.assertFalse(asyncio.run(watcher.poll_once()))
        trigger.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
