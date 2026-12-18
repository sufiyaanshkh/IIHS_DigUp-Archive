from __future__ import annotations

import os
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.auth.database import connect, migrate
from app.auth.sessions import SESSION_COOKIE, create_session
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.main import create_app


class ArchiveUploadTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.db_path = self.tmp / "auth.sqlite"
        migrate(self.db_path)
        self.media_root = self.tmp / "archive_root"
        self.media_root.mkdir()

        self.settings = replace(
            Settings.from_env(),
            environment="development",
            public_origin="https://testserver",
            allowed_origins=("https://testserver",),
        )
        self.engine_settings = EngineSettings(
            executable=self.tmp / "digup",
            index_dir=self.tmp / "index",
            model_dir=self.tmp / "models",
            roots=(self.media_root,),
        )
        self.fake_digup = MagicMock()
        self.fake_digup.settings = self.engine_settings
        self.fake_digup.index_job = MagicMock()
        self.fake_digup.index_job.start = AsyncMock()
        self.fake_digup.index_job.after_sync = None
        self.fake_digup.close = AsyncMock()

        self.app = create_app(
            settings=self.settings,
            db_path=str(self.db_path),
            engine_settings=self.engine_settings,
            digup=self.fake_digup,
            settings_path=str(self.tmp / "settings.json"),
        )
        with connect(self.db_path) as conn:
            conn.execute(
                "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                "VALUES('emp-1', 'member@iihs.ac.in', 'Team Member', 'EMPLOYEE', 'ACTIVE', 'now', 'now')"
            )
            conn.commit()
            self.cookie_token = create_session(conn, "emp-1", self.settings)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _authed_client(self) -> tuple[TestClient, dict[str, str]]:
        client = TestClient(self.app, base_url="https://testserver")
        client.cookies.set(SESSION_COOKIE, self.cookie_token)
        csrf = client.get("/auth/session").headers["x-csrf-token"]
        return client, {"origin": "https://testserver", "x-csrf-token": csrf}

    def test_upload_requires_csrf_and_rejects_traversal_and_executables(self) -> None:
        with TestClient(self.app, base_url="https://testserver") as client:
            client.cookies.set(SESSION_COOKIE, self.cookie_token)
            csrf = client.get("/auth/session").headers["x-csrf-token"]
            headers = {"origin": "https://testserver", "x-csrf-token": csrf}

            no_csrf = client.post(
                "/api/archive/upload?relative_path=photo.jpg&folder=Event",
                content=b"img",
            )
            self.assertEqual(no_csrf.status_code, 403)

            traversal = client.post(
                "/api/archive/upload?relative_path=../escape.jpg&folder=Event",
                headers=headers,
                content=b"img",
            )
            self.assertEqual(traversal.status_code, 422)

            hidden = client.post(
                "/api/archive/upload?relative_path=.env&folder=Event",
                headers=headers,
                content=b"secret",
            )
            self.assertEqual(hidden.status_code, 422)

            exe = client.post(
                "/api/archive/upload?relative_path=installer.exe&folder=Event",
                headers=headers,
                content=b"mz",
            )
            self.assertEqual(exe.status_code, 422)

    def test_upload_streams_file_dedupes_name_and_triggers_indexing(self) -> None:
        with patch.dict(os.environ, {"IIHS_GUARDED_INDEXING_ENABLED": "true"}, clear=False):
            with TestClient(self.app, base_url="https://testserver") as client:
                client.cookies.set(SESSION_COOKIE, self.cookie_token)
                csrf = client.get("/auth/session").headers["x-csrf-token"]
                headers = {"origin": "https://testserver", "x-csrf-token": csrf}

                first = client.post(
                    "/api/archive/upload?relative_path=Day1/photo.jpg&folder=Urban%20Arc%202026&trigger_index=false",
                    headers=headers,
                    content=b"jpeg-bytes-1",
                )
                self.assertEqual(first.status_code, 200, first.text)
                payload1 = first.json()
                self.assertEqual(payload1["target_folder"], "Uploads/Urban Arc 2026")
                self.assertEqual(payload1["filename"], "photo.jpg")
                self.assertFalse(payload1["indexing_triggered"])
                self.assertNotIn(str(self.media_root), first.text)

                second = client.post(
                    "/api/archive/upload?relative_path=Day1/photo.jpg&folder=Urban%20Arc%202026&trigger_index=true",
                    headers=headers,
                    content=b"jpeg-bytes-2",
                )
                self.assertEqual(second.status_code, 200, second.text)
                payload2 = second.json()
                self.assertEqual(payload2["filename"], "photo_1.jpg")
                self.assertTrue(payload2["indexing_triggered"])

        dest_dir = self.media_root / "Uploads" / "Urban Arc 2026" / "Day1"
        self.assertEqual((dest_dir / "photo.jpg").read_bytes(), b"jpeg-bytes-1")
        self.assertEqual((dest_dir / "photo_1.jpg").read_bytes(), b"jpeg-bytes-2")
        self.fake_digup.index_job.start.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
