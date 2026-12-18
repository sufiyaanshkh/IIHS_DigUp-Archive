from __future__ import annotations

import io
import os
import subprocess
import tempfile
import unittest
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient
from PIL import Image

from app.auth.database import connect as auth_connect, migrate
from app.auth.sessions import SESSION_COOKIE, create_session
from app.catalog.db import connect as catalog_connect, init_db
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.engine.supervisor import DigUpAdapter
from app.main import create_app


class CatalogDuplicatesTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.auth_db = self.tmp / "auth.sqlite"
        self.catalog_db = self.tmp / "catalog.sqlite"
        migrate(self.auth_db)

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
            roots=(),
        )
        self.fake_digup = MagicMock()
        self.fake_digup.settings = self.engine_settings
        self.fake_digup.index_job = MagicMock()
        self.fake_digup.index_job.after_sync = None
        self.fake_digup.close = AsyncMock()

        self.app = create_app(
            settings=self.settings,
            db_path=str(self.auth_db),
            engine_settings=self.engine_settings,
            digup=self.fake_digup,
            settings_path=str(self.tmp / "settings.json"),
        )
        with closing(auth_connect(self.auth_db)) as conn:
            conn.execute(
                "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                "VALUES('emp-1', 'emp1@iihs.ac.in', 'Staff One', 'EMPLOYEE', 'ACTIVE', 'now', 'now')"
            )
            conn.commit()
            self.emp_cookie = create_session(conn, "emp-1", self.settings)

        self._seed_catalog()

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _seed_catalog(self) -> None:
        init_db(self.catalog_db)
        with closing(catalog_connect(self.catalog_db)) as conn:
            conn.execute(
                """
                INSERT INTO drives(
                    id, sheet_name, display_name, category, capacity_gb, utilised_gb, available_gb,
                    utilisation_pct, health, format, moved_to_nas, nas_link, freefilesync_done,
                    updated_by, updated_date, drive_footage, comments, anomalies_json, updated_at
                ) VALUES
                    (1, 'ML1', 'ML1 Primary', 'Media Lab', 4000, 2500, 1500, 62.5, 'Good', 'exFAT', 'Yes',
                     'nas://ml1', 'Done', 'Asha', '2025-08-15', 'TESF masters', '', '[]', '2025-08-15T10:00:00+00:00'),
                    (2, 'Copy of ML1', 'Copy of ML1 Vault', 'Media Lab', 4000, 2400, 1600, 60.0, 'OK', 'exFAT', 'No',
                     '', 'Pending', 'Ravi', '2025-08-18', 'Mirror of ML1', '', '[]', '2025-08-18T10:00:00+00:00'),
                    (3, 'C2', 'C2 Campus Vault', 'Campus', 2000, 1500, 500, 75.0, 'Good', 'NTFS', 'No',
                     '', 'No', 'Meera', '2025-08-20', 'Campus shoots', '', '[]', '2025-08-20T10:00:00+00:00'),
                    (4, '14 C2 Copy', '14 C2 Copy', 'Campus', 2000, 1450, 550, 72.5, 'Critical', 'NTFS', 'No',
                     '', 'Yes', 'Meera', '2025-08-21', 'Backup of C2', '', '[]', '2025-08-21T10:00:00+00:00'),
                    (5, 'ML9', 'ML9 Field A', 'Media Lab', 4000, 1200, 2800, 30.0, 'Good', 'exFAT', 'No',
                     '', 'No', 'Ravi', '2025-08-22', 'Field A', '', '[]', '2025-08-22T10:00:00+00:00'),
                    (6, 'ML10', 'ML10 Field B', 'Media Lab', 4000, 900, 3100, 22.5, 'OK', 'exFAT', 'No',
                     '', '', 'Ravi', '2025-08-22', 'Field B', '', '[]', '2025-08-22T10:00:00+00:00')
                """
            )
            conn.execute(
                """
                INSERT INTO drive_folders(
                    id, drive_id, folder_name, size_pre_gb, size_post_gb, effective_size_gb,
                    cleanup_status, nas_ingest_status, updated_by, notes,
                    project_slug, project_name, parsed_year, parsed_city, updated_at
                ) VALUES
                    -- Cross-drive duplicate across 3 drives (ML1, Copy of ML1, C2) with punctuation/case differences
                    (10, 1, '2022_TESF_Bengaluru-Workshop', 600, 600, 600.0, 'Cleaned', 'Ingested', 'Asha', '',
                     'tesf', 'TESF', 2022, 'Bengaluru', '2025-08-15T10:00:00+00:00'),
                    (11, 2, '2022 tesf bengaluru workshop', 580, 580, 580.0, 'Pending', 'Pending', 'Ravi', '',
                     'tesf', 'TESF', 2022, 'Bengaluru', '2025-08-18T10:00:00+00:00'),
                    (12, 3, '2022-TESF-Bengaluru_Workshop', 500, 500, 500.0, 'Pending', 'Pending', 'Meera', '',
                     'tesf', 'TESF', 2022, 'Bengaluru', '2025-08-20T10:00:00+00:00'),

                    -- Deleted copy should be ignored (only 1 non-deleted copy remains -> not a duplicate)
                    (13, 1, 'Deleted_Everywhere_Folder', 300, 300, 300.0, 'Cleaned', 'Ingested', 'Asha', '',
                     'tesf', 'TESF', 2021, 'Pune', '2025-08-15T10:00:00+00:00'),
                    (14, 2, 'Deleted_Everywhere_Folder', 300, 300, 300.0, 'Deleted', 'Pending', 'Ravi', '',
                     'tesf', 'TESF', 2021, 'Pune', '2025-08-18T10:00:00+00:00'),

                    -- Zero-GB folder should be ignored
                    (15, 1, 'Zero_Size_Folder', 0, 0, 0.0, 'Pending', 'Pending', 'Asha', '',
                     'other', 'Other', NULL, NULL, '2025-08-15T10:00:00+00:00'),
                    (16, 2, 'Zero_Size_Folder', 100, 100, 100.0, 'Pending', 'Pending', 'Ravi', '',
                     'other', 'Other', NULL, NULL, '2025-08-18T10:00:00+00:00'),

                    -- Same-drive duplicate only (distinct drives == 1 -> not a cross-drive duplicate)
                    (17, 1, 'Single_Drive_Only', 200, 200, 200.0, 'Pending', 'Pending', 'Asha', '',
                     'other', 'Other', NULL, NULL, '2025-08-15T10:00:00+00:00'),
                    (18, 1, 'Single Drive Only', 150, 150, 150.0, 'Pending', 'Pending', 'Asha', '',
                     'other', 'Other', NULL, NULL, '2025-08-15T10:00:00+00:00'),

                    -- Overlap-based copy pair between ML9 (3 folders) and ML10 (2 folders, both shared -> 100% overlap)
                    (19, 5, 'UrbanLens_Chennai_2024', 400, 400, 400.0, 'Cleaned', 'Ingested', 'Ravi', '',
                     'urban-lens', 'Urban Lens', 2024, 'Chennai', '2025-08-22T10:00:00+00:00'),
                    (20, 6, 'UrbanLens Chennai 2024', 400, 400, 400.0, 'Pending', 'Pending', 'Ravi', '',
                     'urban-lens', 'Urban Lens', 2024, 'Chennai', '2025-08-22T10:00:00+00:00'),
                    (21, 5, 'UrbanLens_Kochi_2024', 250, 250, 250.0, 'Cleaned', 'Ingested', 'Ravi', '',
                     'urban-lens', 'Urban Lens', 2024, 'Kochi', '2025-08-22T10:00:00+00:00'),
                    (22, 6, 'UrbanLens_Kochi_2024', 250, 250, 250.0, 'Pending', 'Pending', 'Ravi', '',
                     'urban-lens', 'Urban Lens', 2024, 'Kochi', '2025-08-22T10:00:00+00:00'),
                    (23, 5, 'Unique_Field_Notes', 100, 100, 100.0, 'Pending', 'Pending', 'Ravi', '',
                     'other', 'Other', 2024, NULL, '2025-08-22T10:00:00+00:00'),

                    -- Shared folder on C2 and 14 C2 Copy
                    (24, 3, 'Kengeri_Aerial_2023', 320, 320, 320.0, 'Cleaned', 'Pending', 'Meera', '',
                     'campus-kengeri', 'Campus & Kengeri', 2023, 'Kengeri', '2025-08-20T10:00:00+00:00'),
                    (25, 4, 'Kengeri Aerial 2023', 310, 310, 310.0, 'Pending', 'Pending', 'Meera', '',
                     'campus-kengeri', 'Campus & Kengeri', 2023, 'Kengeri', '2025-08-21T10:00:00+00:00')
                """
            )
            conn.commit()

    def _client(self) -> TestClient:
        client = TestClient(self.app, base_url="https://testserver")
        client.cookies.set(SESSION_COOKIE, self.emp_cookie)
        return client

    def test_duplicates_requires_auth(self) -> None:
        with TestClient(self.app, base_url="https://testserver") as client:
            resp = client.get("/api/catalog/duplicates")
            self.assertEqual(resp.status_code, 401)

    def test_duplicates_respects_disabled_flag(self) -> None:
        with patch.dict(os.environ, {"IIHS_CATALOG_ENABLED": "false"}):
            with self._client() as client:
                resp = client.get("/api/catalog/duplicates")
                self.assertEqual(resp.status_code, 404)

    def test_duplicates_groups_reclaimable_and_copy_pairs(self) -> None:
        with patch.dict(os.environ, {"IIHS_CATALOG_DB": str(self.catalog_db)}):
            with self._client() as client:
                resp = client.get("/api/catalog/duplicates")
                self.assertEqual(resp.status_code, 200, resp.text)
                payload = resp.json()

        groups = payload["folder_duplicates"]
        by_norm = {g["normalized_name"]: g for g in groups}

        # Ignored folders must not appear
        self.assertNotIn("deleted everywhere folder", by_norm)
        self.assertNotIn("zero size folder", by_norm)
        self.assertNotIn("single drive only", by_norm)

        # Expected 4 duplicate groups, sorted by reclaimable_gb DESC
        self.assertEqual(
            [g["normalized_name"] for g in groups],
            [
                "2022 tesf bengaluru workshop",
                "urbanlens chennai 2024",
                "kengeri aerial 2023",
                "urbanlens kochi 2024",
            ],
        )

        tesf = by_norm["2022 tesf bengaluru workshop"]
        self.assertEqual(tesf["drive_count"], 3)
        self.assertEqual(tesf["copy_count"], 3)
        self.assertEqual(tesf["total_gb"], 1680.0)
        self.assertEqual(tesf["reclaimable_gb"], 1080.0)
        self.assertEqual(tesf["project_slug"], "tesf")
        self.assertEqual(tesf["project_name"], "TESF")
        self.assertEqual(len(tesf["copies"]), 3)
        self.assertEqual(
            set(tesf["copies"][0].keys()),
            {
                "folder_id",
                "drive_id",
                "sheet_name",
                "drive_display_name",
                "drive_health",
                "moved_to_nas",
                "folder_name",
                "effective_size_gb",
                "cleanup_status",
                "nas_ingest_status",
            },
        )

        # Copy pairs: (ML1 -> Copy of ML1), (C2 -> 14 C2 Copy), (ML9 -> ML10 overlap)
        pairs = payload["drive_copy_pairs"]
        pair_sheets = {(p["primary_sheet_name"], p["copy_sheet_name"]): p for p in pairs}
        self.assertIn(("ML1", "Copy of ML1"), pair_sheets)
        self.assertIn(("C2", "14 C2 Copy"), pair_sheets)
        self.assertIn(("ML9", "ML10"), pair_sheets)

        ml_pair = pair_sheets[("ML1", "Copy of ML1")]
        self.assertEqual(ml_pair["shared_folder_count"], 1)
        self.assertEqual(ml_pair["shared_gb"], 580.0)
        self.assertEqual(ml_pair["freefilesync_done"], "Pending")

        c2_pair = pair_sheets[("C2", "14 C2 Copy")]
        self.assertEqual(c2_pair["shared_folder_count"], 1)
        self.assertEqual(c2_pair["shared_gb"], 310.0)
        self.assertEqual(c2_pair["freefilesync_done"], "Yes")

        overlap_pair = pair_sheets[("ML9", "ML10")]
        self.assertEqual(overlap_pair["shared_folder_count"], 2)
        self.assertEqual(overlap_pair["shared_gb"], 650.0)
        self.assertIn("overlap", overlap_pair["match_reason"].lower())

        # Summary verification
        summary = payload["summary"]
        self.assertEqual(summary["duplicate_group_count"], 4)
        self.assertEqual(summary["duplicate_folder_copies"], 9)
        self.assertEqual(summary["reclaimable_gb"], round(1080.0 + 400.0 + 310.0 + 250.0, 2))
        self.assertEqual(summary["copy_pair_count"], 3)
        # ML1->Copy of ML1 (Pending) and ML9->ML10 (No) are unverified; C2->14 C2 Copy (Yes) is verified
        self.assertEqual(summary["unverified_copy_pairs"], 2)


class MediaStoryboardTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp / "archive_root"
        self.root.mkdir()
        self.cache_dir = self.tmp / "preview_cache"
        self.auth_db = self.tmp / "auth.sqlite"
        migrate(self.auth_db)

        self.video = self.root / "clip.mp4"
        self.video.write_bytes(b"fake-video-bytes-for-storyboard-test")
        self.image = self.root / "still.jpg"
        self.image.write_bytes(b"fake-image-bytes")

        self.settings = replace(
            Settings.from_env(),
            environment="development",
            public_origin="https://testserver",
            allowed_origins=("https://testserver",),
        )
        self.engine_settings = EngineSettings(
            executable=self.tmp / "missing-digup",
            index_dir=self.tmp / "index",
            model_dir=self.tmp / "models",
            roots=(self.root,),
        )
        self.adapter = DigUpAdapter(self.engine_settings)
        self.app = create_app(
            settings=self.settings,
            db_path=str(self.auth_db),
            engine_settings=self.engine_settings,
            digup=self.adapter,
            settings_path=str(self.tmp / "settings.json"),
        )
        with closing(auth_connect(self.auth_db)) as conn:
            conn.execute(
                "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                "VALUES('emp-1', 'emp1@iihs.ac.in', 'Staff One', 'EMPLOYEE', 'ACTIVE', 'now', 'now')"
            )
            conn.commit()
            self.cookie = create_session(conn, "emp-1", self.settings)
            row = conn.execute("SELECT id FROM sessions WHERE user_id = 'emp-1'").fetchone()
            self.session_id = str(row["id"])

        video_hit = self.adapter._register_hit(
            {"path": str(self.video), "kind": "video", "info": {"duration": "30"}},
            self.session_id,
        )
        image_hit = self.adapter._register_hit(
            {"path": str(self.image), "kind": "image", "info": {}},
            self.session_id,
        )
        assert video_hit is not None and image_hit is not None
        self.video_handle = video_hit["id"]
        self.image_handle = image_hit["id"]

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _client(self) -> TestClient:
        client = TestClient(self.app, base_url="https://testserver")
        client.cookies.set(SESSION_COOKIE, self.cookie)
        return client

    def test_storyboard_requires_auth(self) -> None:
        with TestClient(self.app, base_url="https://testserver") as client:
            resp = client.get(f"/api/media/{self.video_handle}/storyboard")
            self.assertEqual(resp.status_code, 401)

    def test_storyboard_rejects_non_video(self) -> None:
        with self._client() as client:
            resp = client.get(f"/api/media/{self.image_handle}/storyboard")
            self.assertEqual(resp.status_code, 400)
            self.assertEqual(resp.json()["detail"], "Storyboard is only available for video files")

    def test_storyboard_returns_503_when_ffmpeg_missing_without_path_leak(self) -> None:
        with patch.dict(os.environ, {"IIHS_PREVIEW_CACHE_DIR": str(self.cache_dir)}):
            with patch("app.api.routes.archive.shutil.which", return_value=None):
                with self._client() as client:
                    resp = client.get(f"/api/media/{self.video_handle}/storyboard")
                    self.assertEqual(resp.status_code, 503)
                    self.assertEqual(
                        resp.json()["detail"],
                        "Video storyboard tool is not available on the server",
                    )
                    self.assertNotIn(str(self.root), resp.text)
                    self.assertNotIn(str(self.video), resp.text)

    def test_storyboard_stitches_frames_and_uses_cache(self) -> None:
        recorded_cmds: list[list[str]] = []

        def fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[bytes]:
            recorded_cmds.append(cmd)
            out_pattern = cmd[-1]
            out_dir = Path(out_pattern).parent
            colors = [(200, 40, 40), (40, 200, 40), (40, 40, 200), (200, 200, 40)]
            for idx, color in enumerate(colors, start=1):
                img = Image.new("RGB", (160, 90), color)
                img.save(out_dir / f"frame_{idx:02d}.jpg", format="JPEG")
            return subprocess.CompletedProcess(cmd, 0, b"", b"")

        with patch.dict(os.environ, {"IIHS_PREVIEW_CACHE_DIR": str(self.cache_dir)}):
            with patch("app.api.routes.archive.shutil.which", return_value="/usr/bin/ffmpeg"):
                with patch("app.api.routes.archive.subprocess.run", side_effect=fake_run) as mock_run:
                    with self._client() as client:
                        first = client.get(f"/api/media/{self.video_handle}/storyboard")
                        self.assertEqual(first.status_code, 200, first.text)
                        self.assertEqual(first.headers["content-type"], "image/jpeg")
                        self.assertEqual(first.headers["x-storyboard-frames"], "4")
                        self.assertEqual(first.headers["cache-control"], "private, max-age=3600")

                        with Image.open(io.BytesIO(first.content)) as stitched:
                            self.assertEqual(stitched.size, (160 * 4, 90))

                        # Verify protocol_whitelist precedes -i
                        self.assertEqual(mock_run.call_count, 1)
                        cmd = recorded_cmds[0]
                        self.assertIn("-protocol_whitelist", cmd)
                        wl_idx = cmd.index("-protocol_whitelist")
                        self.assertEqual(cmd[wl_idx + 1], "file")
                        self.assertLess(wl_idx, cmd.index("-i"))

                        # Second call must hit PreviewCache and not invoke ffmpeg again
                        second = client.get(f"/api/media/{self.video_handle}/storyboard")
                        self.assertEqual(second.status_code, 200)
                        self.assertEqual(second.headers["content-type"], "image/jpeg")
                        self.assertEqual(second.headers["x-storyboard-frames"], "4")
                        self.assertEqual(mock_run.call_count, 1)


if __name__ == "__main__":
    unittest.main()
