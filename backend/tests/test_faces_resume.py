from __future__ import annotations

import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from app.faces.config import FacesConfig
from app.faces.db import initialize
from app.faces.models import model_paths
from app.faces.scanner import _write_scan_state
from app.faces.service import FaceService


class FaceScanResumeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.config = FacesConfig(
            self.root / "faces",
            self.root / "faces" / "models",
            b"f" * 32,
        )
        initialize(self.config)
        self.service = FaceService(self.config)
        self.service.database_path = self.config.data_dir / "faces.sqlite"

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _state(self, **changes) -> dict:
        state = {
            "state": "scanning",
            "done": 1,
            "total": 3,
            "detections": 1,
            "errors": 0,
            "message": None,
            "job_id": "interrupted-job",
            "parent_pid": None,
            "worker_pid": None,
            "stop_requested": False,
            "resume_on_restart": False,
            "person_id": None,
            "rescan_all": False,
        }
        state.update(changes)
        _write_scan_state(self.config, state)
        return state

    def _install_synthetic_model_files(self) -> None:
        for path in model_paths(self.config.model_dir):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"synthetic model placeholder")

    def test_running_scan_resumes_when_synthetic_model_files_exist(self) -> None:
        self._install_synthetic_model_files()
        self._state()
        with patch.object(
            self.service, "start_scan", new=AsyncMock(return_value={"state": "queued"})
        ) as start_scan:
            result = asyncio.run(self.service.resume_interrupted_scan())
        self.assertEqual(result, {"state": "queued"})
        start_scan.assert_awaited_once_with(person_id=None, rescan_all=False)

    def test_admin_stopped_scan_is_not_resumed(self) -> None:
        self._install_synthetic_model_files()
        self._state(
            state="stopped",
            stop_requested=True,
            resume_on_restart=False,
        )
        with patch.object(self.service, "start_scan", new=AsyncMock()) as start_scan:
            result = asyncio.run(self.service.resume_interrupted_scan())
        self.assertIsNone(result)
        start_scan.assert_not_awaited()

    def test_safety_paused_scan_is_not_resumed(self) -> None:
        self._install_synthetic_model_files()
        self._state(state="paused", message="DigUp index owner is busy")
        with patch.object(self.service, "start_scan", new=AsyncMock()) as start_scan:
            result = asyncio.run(self.service.resume_interrupted_scan())
        self.assertIsNone(result)
        start_scan.assert_not_awaited()

    def test_queued_scan_is_not_resumed_because_it_never_started(self) -> None:
        self._install_synthetic_model_files()
        self._state(state="queued")
        with patch.object(self.service, "start_scan", new=AsyncMock()) as start_scan:
            result = asyncio.run(self.service.resume_interrupted_scan())
        self.assertIsNone(result)
        start_scan.assert_not_awaited()

    def test_interrupted_scan_waits_when_models_are_not_installed(self) -> None:
        self._state()
        with patch.object(self.service, "start_scan", new=AsyncMock()) as start_scan:
            result = asyncio.run(self.service.resume_interrupted_scan())
        self.assertEqual(result["state"], "paused")
        self.assertEqual(result["resume_reason"], "models_missing")
        self.assertIn("not installed", result["message"])
        start_scan.assert_not_awaited()

    def test_application_shutdown_marks_running_scan_as_resumable(self) -> None:
        self._state()
        process = Mock()
        process.poll.return_value = None
        process.wait.return_value = 0
        self.service._scan_process = process
        asyncio.run(self.service.stop_scan(stop_external=False))
        state = self.service.scan_status()
        self.assertTrue(state["resume_on_restart"])
        self.assertFalse(state["stop_requested"])

    def test_resume_recovery_is_scheduled_without_blocking_startup(self) -> None:
        async def run() -> None:
            entered = asyncio.Event()
            release = asyncio.Event()

            async def wait_for_release():
                entered.set()
                await release.wait()

            with patch.object(
                self.service,
                "resume_interrupted_scan",
                new=AsyncMock(side_effect=wait_for_release),
            ) as resume:
                self.service.start_resume_in_background()
                await asyncio.sleep(0)
                self.assertTrue(entered.is_set())
                self.assertFalse(self.service._resume_task.done())
                resume.assert_awaited_once()
                release.set()
                await self.service._resume_task

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
