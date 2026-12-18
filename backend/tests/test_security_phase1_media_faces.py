from __future__ import annotations

import asyncio
import base64
import json
import os
import shutil
import sqlite3
import struct
import tempfile
import unittest
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.auth.database import connect as auth_connect, migrate as auth_migrate
from app.auth.sessions import SESSION_COOKIE, create_session
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.engine.supervisor import IndexJob, MediaReference
from app.faces import enrollment as faces_enrollment
from app.faces import scanner as faces_scanner
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto
from app.faces.db import connect as faces_connect
from app.faces.enrollment import PreparedEnrollment
from app.faces.service import FaceService, _EnrollmentJob
from app.indexing.owner import GuardedIndexOwner
from app.main import create_app


class Phase1FacesAndMediaSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.auth_db = self.tmp / "auth.sqlite"
        auth_migrate(self.auth_db)

        self.media_root = self.tmp / "archive_root"
        self.media_root.mkdir()
        self.index_dir = self.tmp / "index"
        self.index_dir.mkdir()

        self.settings = replace(
            Settings.from_env(),
            environment="development",
            public_origin="http://127.0.0.1:3000",
            allowed_origins=("http://127.0.0.1:3000",),
        )
        self.engine_settings = EngineSettings(
            executable=self.tmp / "digup",
            index_dir=self.index_dir,
            model_dir=self.tmp / "models",
            roots=(self.media_root,),
        )
        self.fake_digup = MagicMock()
        self.fake_digup.settings = self.engine_settings
        self.fake_digup.index_job = MagicMock()
        self.fake_digup.index_job.start = AsyncMock()
        self.fake_digup.index_job.after_sync = None
        self.fake_digup.close = AsyncMock()
        self.fake_digup.search = AsyncMock(
            return_value={
                "query": "campus",
                "mode": "hybrid",
                "meaning": False,
                "strong": 0,
                "timings_ms": {},
                "warning": None,
                "total": 0,
                "hits": [],
            }
        )

        self.faces_dir = self.tmp / "face-data"
        self.faces_env = patch.dict(
            os.environ,
            {
                "IIHS_FACES_ENABLED": "true",
                "IIHS_FACES_DIR": str(self.faces_dir),
                "IIHS_FACES_KEY": base64.urlsafe_b64encode(b"s" * 32).decode("ascii"),
            },
            clear=False,
        )
        self.faces_env.start()
        self.addCleanup(self.faces_env.stop)

        self.app = create_app(
            settings=self.settings,
            db_path=str(self.auth_db),
            engine_settings=self.engine_settings,
            digup=self.fake_digup,
            settings_path=str(self.tmp / "settings.json"),
        )
        self.faces_service: FaceService = self.app.state.faces
        self.faces_service.initialize()
        self.faces_config = self.faces_service.config
        self.crypto = FaceCrypto(self.faces_config.encryption_key)

        with auth_connect(self.auth_db) as conn:
            for user_id, email, name, role in (
                ("admin-1", "admin1@iihs.ac.in", "Admin One", "ADMIN"),
                ("admin-2", "admin2@iihs.ac.in", "Admin Two", "ADMIN"),
                ("reviewer-1", "reviewer@iihs.ac.in", "Reviewer One", "REVIEWER"),
            ):
                conn.execute(
                    "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                    "VALUES(?, ?, ?, ?, 'ACTIVE', 'now', 'now')",
                    (user_id, email, name, role),
                )
            conn.commit()
            self.admin1_cookie = create_session(conn, "admin-1", self.settings)
            self.admin2_cookie = create_session(conn, "admin-2", self.settings)
            self.reviewer_cookie = create_session(conn, "reviewer-1", self.settings)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _client_headers(self, client: TestClient, cookie: str) -> dict[str, str]:
        client.cookies.set(SESSION_COOKIE, cookie)
        csrf = client.get("/auth/session").headers["x-csrf-token"]
        return {"origin": "http://127.0.0.1:3000", "x-csrf-token": csrf}

    # --- H3: Enrollment active role restriction & PII minimization ---
    def test_h3_enrollment_active_blocks_reviewer_and_hides_pii_from_other_admins(self) -> None:
        prepared = PreparedEnrollment(
            root_identity="root-id",
            people=[{"id": "p1", "folder": "Alice", "display_name": "Alice Smith", "email": "alice@iihs.ac.in"}],
            photos={},
        )
        job = _EnrollmentJob(
            id="job-1",
            actor_user_id="admin-1",
            root_path=self.tmp,
            root_identity="root-id",
            relative_path="SecretHRFolder",
            state="ready",
            done=4,
            total=10,
            prepared=prepared,
        )
        self.faces_service._jobs[job.id] = job

        with TestClient(self.app, base_url="http://127.0.0.1:3000") as client:
            client.cookies.set(SESSION_COOKIE, self.reviewer_cookie)
            reviewer_resp = client.get("/api/faces/enrollment/active")
            self.assertEqual(reviewer_resp.status_code, 403)

            client.cookies.set(SESSION_COOKIE, self.admin1_cookie)
            owner_resp = client.get("/api/faces/enrollment/active")
            self.assertEqual(owner_resp.status_code, 200)
            owner_job = owner_resp.json()["job"]
            self.assertEqual(owner_job["relative_path"], "SecretHRFolder")
            self.assertEqual(len(owner_job["people"]), 1)

            client.cookies.set(SESSION_COOKIE, self.admin2_cookie)
            other_resp = client.get("/api/faces/enrollment/active")
            self.assertEqual(other_resp.status_code, 200)
            other_job = other_resp.json()["job"]
            self.assertEqual(
                other_job,
                {"state": "ready", "total_files": 10, "processed_files": 4},
            )
            self.assertNotIn("people", other_job)
            self.assertNotIn("relative_path", other_job)

    # --- H4: POST /api/faces/reset no NameError & cancels via cancel_event ---
    def test_h4_reset_endpoint_succeeds_cancels_jobs_and_audits(self) -> None:
        job = _EnrollmentJob(
            id="job-reset",
            actor_user_id="admin-1",
            root_path=self.tmp,
            root_identity="root-id",
            relative_path="Staff",
            state="running",
        )
        self.faces_service._jobs[job.id] = job

        with TestClient(self.app, base_url="http://127.0.0.1:3000") as client:
            headers = self._client_headers(client, self.admin1_cookie)
            resp = client.post("/api/faces/reset", headers=headers)
            self.assertEqual(resp.status_code, 200, resp.text)
            self.assertTrue(resp.json()["reset"])

        self.assertTrue(job.cancel_event.is_set())
        self.assertEqual(self.faces_service._jobs, {})
        events, _ = self.faces_service.list_audit_events(limit=20, offset=0)
        self.assertIn("face_data.reset", {e["action"] for e in events})

    # --- H5: Embeddings nulled on terminal review + retention purges rejected & hard negatives ---
    def test_h5_review_and_reject_null_embeddings_and_retention_purges_rejected_and_hard_negatives(self) -> None:
        with faces_connect(self.faces_config) as conn:
            for pid, name in (("p1", "Person One"), ("p2", "Person Two")):
                conn.execute(
                    "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                    "VALUES(?,?,?,'active','consented','2025-01-01T00:00:00+00:00')",
                    (pid, name, name.casefold()),
                )
            for det_id, status, created_at in (
                ("det-reject", "review", "2000-01-01T00:00:00+00:00"),
                ("det-confirm", "review", datetime.now(timezone.utc).isoformat()),
                ("det-search-reject", "confirmed", datetime.now(timezone.utc).isoformat()),
            ):
                enc = self.crypto.encrypt(
                    struct.pack("<2f", 1.0, 0.0),
                    associated_data=f"detection:{det_id}".encode(),
                )
                conn.execute(
                    "INSERT INTO media_files(id,root_id,relative_path,size,mtime_ns,kind,pipeline_version,status) "
                    "VALUES(?,?,?,?,?,'image','faces-v1:test','done')",
                    (f"media-{det_id}", "root-1", f"{det_id}.jpg", 10, 100),
                )
                conn.execute(
                    "INSERT INTO detections(id,media_id,bbox,det_score,quality,person_id,match_score,"
                    "runner_up_score,status,model_id,embedding,created_at) "
                    "VALUES(?,?,'[0.1,0.1,0.2,0.2]',0.9,'{}','p1',0.8,0.2,?,'m1',?,?)",
                    (det_id, f"media-{det_id}", status, enc, created_at),
                )
                if status == "review":
                    conn.execute(
                        "INSERT INTO review(id,detection_id,proposed_person_id,status,created_at,updated_at) "
                        "VALUES(?,?,?,'open',?,?)",
                        (f"rev-{det_id}", det_id, "p1", created_at, created_at),
                    )
            # Insert an old hard negative
            hn_enc = self.crypto.encrypt(
                struct.pack("<2f", 0.0, 1.0),
                associated_data=b"hard-negative:old-hn",
            )
            conn.execute(
                "INSERT INTO face_hard_negatives(id,person_id,detection_id,embedding,model_id,created_by,created_at) "
                "VALUES('old-hn','p1','det-old',?,'m1','admin-1','2000-01-01T00:00:00+00:00')",
                (hn_enc,),
            )
            conn.commit()

        self.faces_service.review_detection(
            detection_id="det-reject",
            action="reject",
            person_id=None,
            reason="Not a match",
            actor_user_id="reviewer-1",
            request_id=None,
        )
        self.faces_service.review_detection(
            detection_id="det-confirm",
            action="confirm",
            person_id=None,
            reason="Confirmed",
            actor_user_id="reviewer-1",
            request_id=None,
        )
        self.faces_service.reject_search_match(
            actor_user_id="reviewer-1",
            request_id=None,
            root_id="root-1",
            relative_path="det-search-reject.jpg",
            size=10,
            mtime_ns=100,
            person_id="p1",
        )

        with faces_connect(self.faces_config) as conn:
            for det_id in ("det-reject", "det-confirm", "det-search-reject"):
                row = conn.execute(
                    "SELECT embedding FROM detections WHERE id=?", (det_id,)
                ).fetchone()
                self.assertIsNone(row["embedding"], det_id)

        self.faces_service.set_retention_policy(
            former_employee_days=None,
            review_detection_days=30,
            actor_user_id="admin-1",
            request_id="policy",
        )
        purge = self.faces_service.run_retention_purge(
            actor_user_id="admin-1",
            request_id="purge",
        )
        self.assertEqual(purge["review_detections_purged"], 1)
        self.assertEqual(purge["hard_negatives_purged"], 1)
        with faces_connect(self.faces_config) as conn:
            self.assertIsNone(
                conn.execute("SELECT id FROM detections WHERE id='det-reject'").fetchone()
            )
            self.assertIsNone(
                conn.execute("SELECT id FROM face_hard_negatives WHERE id='old-hn'").fetchone()
            )
            self.assertIsNotNone(
                conn.execute("SELECT id FROM detections WHERE id='det-confirm'").fetchone()
            )

    # --- H6 + M7: open-local allowlist & upload hardening ---
    def test_h6_open_local_blocks_html_and_code_and_allows_image(self) -> None:
        html_file = self.media_root / "page.html"
        html_file.write_text("<html></html>", encoding="utf-8")
        py_file = self.media_root / "script.py"
        py_file.write_text("print('hi')", encoding="utf-8")
        jpg_file = self.media_root / "photo.jpg"
        jpg_file.write_bytes(b"\xff\xd8\xff")

        def make_ref(path: Path, kind: str, *, code: bool = False) -> MediaReference:
            return MediaReference(
                path=path,
                root=self.media_root,
                hit={"kind": kind, "name": path.name},
                session_id="sess",
                expires_at=9999999999.0,
                code=code,
            )

        with patch.dict(os.environ, {"IIHS_NATIVE_FOLDER_PICKER": "1"}, clear=False):
            with TestClient(
                self.app,
                base_url="http://127.0.0.1:3000",
                client=("127.0.0.1", 50000),
            ) as client:
                headers = self._client_headers(client, self.admin1_cookie)

                self.fake_digup.media.return_value = make_ref(html_file, "doc")
                r_html = client.post("/api/media/h1/open-local", headers=headers)
                self.assertEqual(r_html.status_code, 415)

                self.fake_digup.media.return_value = make_ref(py_file, "code", code=True)
                r_code = client.post("/api/media/h2/open-local", headers=headers)
                self.assertEqual(r_code.status_code, 415)

                self.fake_digup.media.return_value = make_ref(jpg_file, "image")
                with patch("app.api.routes.archive.subprocess.run") as mock_run:
                    r_img = client.post("/api/media/h3/open-local", headers=headers)
                    self.assertEqual(r_img.status_code, 200)
                    mock_run.assert_called_once()
                    _, kwargs = mock_run.call_args
                    self.assertEqual(kwargs.get("timeout"), 5)

    def test_h6_m7_upload_rejects_dangerous_extensions_checks_disk_and_handles_race(self) -> None:
        with TestClient(self.app, base_url="http://127.0.0.1:3000") as client:
            headers = self._client_headers(client, self.admin1_cookie)

            for bad_name in ("run.command", "evil.html", "script.py", "icon.svg", "app.js"):
                resp = client.post(
                    f"/api/archive/upload?relative_path={bad_name}&folder=Test",
                    headers=headers,
                    content=b"payload",
                )
                self.assertEqual(resp.status_code, 422, bad_name)

            low_disk = shutil._ntuple_diskusage(1024 * 1024 * 1024, 1024 * 1024 * 900, 1024 * 1024)
            with patch("app.api.routes.archive.shutil.disk_usage", return_value=low_disk):
                resp_low = client.post(
                    "/api/archive/upload?relative_path=ok.jpg&folder=Test",
                    headers=headers,
                    content=b"jpgdata",
                )
                self.assertEqual(resp_low.status_code, 507)

            with patch("app.api.routes.archive.os.link", side_effect=FileExistsError("race")):
                resp_race = client.post(
                    "/api/archive/upload?relative_path=race.jpg&folder=Test",
                    headers=headers,
                    content=b"jpgdata",
                )
                self.assertEqual(resp_race.status_code, 409)

    # --- M5: No absolute paths in preview/frame/index errors ---
    def test_m5_preview_and_frame_hide_engine_paths_but_keep_bounds_errors(self) -> None:
        jpg_file = self.media_root / "photo.jpg"
        jpg_file.write_bytes(b"\xff\xd8\xff")
        ref = MediaReference(
            path=jpg_file,
            root=self.media_root,
            hit={"kind": "image", "name": "photo.jpg"},
            session_id="sess",
            expires_at=9999999999.0,
        )
        self.fake_digup.media.return_value = ref

        with TestClient(self.app, base_url="http://127.0.0.1:3000") as client:
            client.cookies.set(SESSION_COOKIE, self.admin1_cookie)

            self.fake_digup.render = AsyncMock(
                side_effect=ValueError(f"cannot open {self.media_root}/secret/photo.jpg")
            )
            r_prev = client.get("/api/media/h1/preview")
            self.assertEqual(r_prev.status_code, 422)
            self.assertNotIn(str(self.media_root), r_prev.text)
            self.assertEqual(r_prev.json()["detail"], "DigUp could not render a preview for this file")

            r_frame = client.get("/api/media/h1/frame?at=1")
            self.assertEqual(r_frame.status_code, 422)
            self.assertNotIn(str(self.media_root), r_frame.text)

            self.fake_digup.render = AsyncMock(
                side_effect=ValueError("PDF page is outside the indexed document")
            )
            r_bounds = client.get("/api/media/h1/preview")
            self.assertEqual(r_bounds.status_code, 422)
            self.assertEqual(r_bounds.json()["detail"], "PDF page is outside the indexed document")

    def test_m5_index_job_and_owner_sanitize_paths_in_errors_and_failed_files(self) -> None:
        job = IndexJob(self.engine_settings)

        class FakeOwner:
            async def run_sync(self, *, on_event=None):
                raise RuntimeError(f"boom at {self.root}/private/file.jpg")

            def __init__(self, root: Path):
                self.root = root

        asyncio.run(job._run_guarded(FakeOwner(self.media_root)))
        self.assertEqual(job._state["state"], "failed")
        self.assertNotIn(str(self.media_root), job._state["error"])
        self.assertNotIn("/", job._state["error"])

        class FakeOwnerWithFailedFiles:
            async def run_sync(self, *, on_event=None):
                return {
                    "state": "completed",
                    "failed_files": [{"name": "a.jpg", "note": "/Users/secret/a.jpg: denied"}],
                    "error": "/Users/secret/index.sqlite corrupted",
                }

        asyncio.run(job._run_guarded(FakeOwnerWithFailedFiles()))
        self.assertNotIn("/Users/secret", job._state["failed_files"][0]["note"])
        self.assertNotIn("/Users/secret", job._state["error"])

    # --- M6: Audit GET /api/faces/scan, no-op retention purge, natural_people sqlite fallback ---
    def test_m6_scan_status_and_noop_retention_purge_are_audited_and_natural_people_falls_back(self) -> None:
        with TestClient(self.app, base_url="http://127.0.0.1:3000") as client:
            headers = self._client_headers(client, self.admin1_cookie)

            r_scan = client.get("/api/faces/scan")
            self.assertEqual(r_scan.status_code, 200)

            r_purge = client.post("/api/faces/retention/purge", headers=headers)
            self.assertEqual(r_purge.status_code, 200)

            with patch.object(
                self.faces_service,
                "list_search_people",
                side_effect=sqlite3.OperationalError("database is locked"),
            ):
                r_search = client.post(
                    "/api/search",
                    headers=headers,
                    json={"query": "campus", "natural_people": True},
                )
                self.assertEqual(r_search.status_code, 200, r_search.text)
                self.assertIn("unavailable", r_search.json().get("warning", "").lower())

        events, _ = self.faces_service.list_audit_events(limit=50, offset=0)
        actions = {e["action"] for e in events}
        self.assertIn("media_scan.status_viewed", actions)
        self.assertIn("face_retention.purge_requested", actions)

    # --- M9: 128 MiB limit & clear job.prepared after apply ---
    def test_m9_non_raw_image_limit_is_128_mib_and_apply_clears_prepared(self) -> None:
        self.assertEqual(faces_enrollment._MAX_PHOTO_BYTES, 128 * 1024 * 1024)
        self.assertEqual(faces_scanner._MAX_IMAGE_BYTES, 128 * 1024 * 1024)

        prepared = PreparedEnrollment(
            root_identity="root-m9",
            people=[
                {
                    "id": "p-m9",
                    "folder": "TestPerson",
                    "display_name": "Test Person",
                    "employee_id": None,
                    "email": None,
                    "status": "active",
                    "photos_found": 0,
                    "usable_photos": 0,
                    "issues": [],
                    "photos": [],
                    "skipped": False,
                }
            ],
            photos={},
        )
        job = _EnrollmentJob(
            id="job-m9",
            actor_user_id="admin-1",
            root_path=self.tmp,
            root_identity="root-m9",
            relative_path="Staff",
            state="ready",
            prepared=prepared,
        )
        self.faces_service._jobs[job.id] = job
        self.faces_service.apply_enrollment(
            job_id=job.id,
            actor_user_id="admin-1",
            request_id="req-m9",
            edits=[],
        )
        self.assertEqual(job.state, "applied")
        self.assertIsNone(job.prepared)

    # --- M10: ffmpeg -protocol_whitelist file before -i ---
    def test_m10_video_frames_passes_protocol_whitelist_file_before_input(self) -> None:
        fake_video = self.tmp / "clip.mp4"
        fake_video.write_bytes(b"video")

        completed = MagicMock()
        completed.returncode = 0
        completed.stderr = b""

        with patch("app.faces.scanner.shutil.which", return_value="/usr/bin/ffmpeg"), \
                patch("app.faces.scanner.subprocess.run", return_value=completed) as mock_run:
            list(faces_scanner._video_frames(fake_video, threads=1))
            mock_run.assert_called_once()
            cmd = mock_run.call_args[0][0]
            proto_idx = cmd.index("-protocol_whitelist")
            input_idx = cmd.index("-i")
            self.assertEqual(cmd[proto_idx + 1], "file")
            self.assertLess(proto_idx, input_idx)


if __name__ == "__main__":
    unittest.main()
