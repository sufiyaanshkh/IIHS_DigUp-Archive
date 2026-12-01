from __future__ import annotations

import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

from app.faces.enrollment_watcher import EnrollmentWatcher


class FacesAutoPipelineTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.employees_dir = self.tmp / "employees"
        self.employees_dir.mkdir()
        (self.employees_dir / "Mohammed").mkdir()
        (self.employees_dir / "Mohammed" / "p1.jpg").write_bytes(b"img1")
        (self.employees_dir / "Priya").mkdir()
        (self.employees_dir / "Priya" / "p1.jpg").write_bytes(b"img2")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_enrollment_watcher_enrolls_only_new_or_changed_employee_folders(self) -> None:
        enrolled_batches: list[list[str]] = []

        async def on_changed(folders: list[Path]) -> None:
            enrolled_batches.append([f.name for f in folders])

        watcher = EnrollmentWatcher(lambda: self.employees_dir, on_changed)

        # First poll establishes baseline without re-enrolling existing folders
        asyncio.run(watcher.poll_once())
        self.assertEqual(enrolled_batches, [])

        # No changes -> nothing triggered
        asyncio.run(watcher.poll_once())
        self.assertEqual(enrolled_batches, [])

        # Add a new employee folder -> ONLY "Aisha" is passed
        aisha = self.employees_dir / "Aisha"
        aisha.mkdir()
        (aisha / "face1.jpg").write_bytes(b"img3")
        asyncio.run(watcher.poll_once())
        self.assertEqual(enrolled_batches, [["Aisha"]])

        # Add a new photo to an existing employee -> ONLY "Mohammed" is passed
        (self.employees_dir / "Mohammed" / "p2.jpg").write_bytes(b"img4")
        asyncio.run(watcher.poll_once())
        self.assertEqual(enrolled_batches, [["Aisha"], ["Mohammed"]])

    def test_enrollment_watcher_skips_missing_directory_safely(self) -> None:
        cb = AsyncMock()
        watcher = EnrollmentWatcher(lambda: self.tmp / "unplugged_dir", cb)
        asyncio.run(watcher.poll_once())
        asyncio.run(watcher.poll_once())
        cb.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
