from __future__ import annotations

import base64
import json
import os
import sqlite3
import struct
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from fastapi.testclient import TestClient

from app.auth.database import connect as connect_auth, migrate
from app.auth.sessions import SESSION_COOKIE, create_session
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto
from app.faces.db import connect, initialize
from app.faces.scanner import source_root_id
from app.main import create_app


class FaceSearchApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.source = self.root / "source"
        self.source.mkdir()
        self.media = self.source / "synthetic-photo.jpg"
        self.media.write_bytes(b"synthetic archive media")
        self.index_dir = self.root / "index"
        self.index_dir.mkdir()
        self.index_path = self.index_dir / "index.sqlite"
        self._create_index()
        self.face_dir = self.root / "face-data"
        self.face_config = FacesConfig(
            self.face_dir,
            self.face_dir / "models",
            b"f" * 32,
        )
        initialize(self.face_config)
        self._seed_faces()
        self.auth_db = self.root / "auth.sqlite"
        self.engine_settings = EngineSettings(
            executable=self.root / "not-installed",
            index_dir=self.index_dir,
            model_dir=self.root / "models",
            roots=(self.source,),
        )
        self.environment = patch.dict(os.environ, {
            "IIHS_FACES_ENABLED": "true",
            "IIHS_FACES_KEY": base64.b64encode(b"f" * 32).decode("ascii"),
            "IIHS_FACES_DIR": str(self.face_dir),
        })
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.app = create_app(
            Settings(None, None, None, None, 43200, True, "https://testserver"),
            str(self.auth_db),
            engine_settings=self.engine_settings,
        )
        migrate(self.auth_db)
        self.reviewer_cookie = self._create_user_session("reviewer", "REVIEWER")
        self.admin_cookie = self._create_user_session("admin", "ADMIN")
        self.employee_cookie = self._create_user_session("employee", "EMPLOYEE")

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _create_index(self) -> None:
        metadata = self.media.stat()
        with closing(sqlite3.connect(self.index_path)) as connection, connection:
            connection.executescript(
                """
                CREATE TABLE files(
                    id INTEGER PRIMARY KEY,
                    path TEXT NOT NULL UNIQUE,
                    kind TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    mtime REAL NOT NULL,
                    inode INTEGER NOT NULL,
                    device INTEGER NOT NULL,
                    state TEXT NOT NULL
                );
                PRAGMA user_version=5;
                """
            )
            connection.execute(
                "INSERT INTO files(path,kind,size,mtime,inode,device,state) "
                "VALUES(?,?,?,?,?,?,'done')",
                (
                    str(self.source.resolve() / self.media.name), "image",
                    metadata.st_size, metadata.st_mtime,
                    metadata.st_ino, metadata.st_dev,
                ),
            )

    def _seed_faces(self) -> None:
        metadata = self.media.stat()
        with connect(self.face_config) as connection:
            connection.execute(
                "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                "VALUES('person-1','Synthetic Person','synthetic person','active','consented','now')"
            )
            connection.execute(
                "INSERT INTO media_files(id,root_id,relative_path,size,mtime_ns,kind,pipeline_version,"
                "status) VALUES(?,?,?,?,?,'image','faces-v1','done')",
                (
                    "media-1", source_root_id(self.source.resolve()), self.media.name,
                    metadata.st_size, metadata.st_mtime_ns,
                ),
            )
            connection.execute(
                "INSERT INTO detections(id,media_id,bbox,det_score,person_id,status,model_id,created_at) "
                "VALUES('detection-1','media-1','[0.1,0.2,0.3,0.4]',0.99,'person-1',"
                "'confirmed','fake-model','now')"
            )

    def _create_user_session(self, user_id: str, role: str) -> str:
        settings = Settings(None, None, None, None, 43200, True, "https://testserver")
        with closing(connect_auth(self.auth_db)) as connection, connection:
            connection.execute(
                "INSERT INTO users(id,entra_tenant_id,entra_object_id,email,display_name,role,status,"
                "created_at,updated_at) VALUES(?,?,?,?,?,?, 'ACTIVE','now','now')",
                (user_id, "tenant", user_id, f"{user_id}@iihs.ac.in", user_id, role),
            )
            cookie = create_session(connection, user_id, settings)
        return cookie

    def _client(self) -> TestClient:
        client = TestClient(self.app, base_url="https://testserver")
        client.cookies.set(SESSION_COOKIE, self.reviewer_cookie)
        return client

    def _insert_review_detection(self) -> None:
        detection_id = "review-detection-1"
        model_id = self.app.state.faces.model_id
        crypto = FaceCrypto(self.face_config.encryption_key)
        reference_id = "review-reference-1"
        reference = crypto.encrypt(
            struct.pack("<2f", 1.0, 0.0),
            associated_data=f"embedding:{reference_id}".encode(),
        )
        embedding = crypto.encrypt(
            struct.pack("<2f", 0.0, 1.0),
            associated_data=f"detection:{detection_id}".encode(),
        )
        with connect(self.face_config) as connection:
            connection.execute(
                "INSERT INTO enrollment_images"
                "(id,person_id,relative_path,sha256,quality,embedding,model_id,accepted,created_at) "
                "VALUES(?,?,?,?,?,?,?,1,'now')",
                (
                    reference_id, "person-1", "synthetic/reference.jpg", "synthetic-hash",
                    json.dumps({"pose_estimate": "frontal", "lighting_mean": 0.5, "lighting_std": 0.2}),
                    reference, model_id,
                ),
            )
            connection.execute(
                "INSERT INTO detections"
                "(id,media_id,bbox,det_score,quality,person_id,match_score,runner_up_score,status,"
                "model_id,embedding,created_at) VALUES(?,'media-1','[0.1,0.2,0.3,0.4]',0.99,?,"
                "'person-1',0.8,0.7,'review',?,?, 'now')",
                (
                    detection_id,
                    json.dumps({"pose_estimate": "profile", "lighting_mean": 0.8, "lighting_std": 0.35}),
                    model_id,
                    embedding,
                ),
            )
            connection.execute(
                "INSERT INTO review(id,detection_id,proposed_person_id,status,created_at,updated_at) "
                "VALUES(?,?,?,'open','now','now')",
                (detection_id, detection_id, "person-1"),
            )

    def _raw_search(self) -> dict:
        metadata = self.media.stat()
        return {
            "query": "synthetic topic",
            "mode": "keyword",
            "meaning": False,
            "strong": 1,
            "timings_ms": {},
            "warning": None,
            "total": 1,
            "hits": [{
                "path": str(self.media),
                "kind": "image",
                "segment": "name",
                "loc": None,
                "loc_end": None,
                "score": 2.5,
                "excerpt": None,
                "info": {},
                "modified": metadata.st_mtime,
                "size": metadata.st_size,
            }],
        }

    def test_text_person_search_widens_and_audits_without_returning_scores(self) -> None:
        self.app.state.digup.search_candidates = AsyncMock(
            side_effect=[
                {"hits": [], "strong": 0, "meaning": False, "ms": {}},
                self._raw_search(),
            ]
        )
        with self._client() as client:
            response = client.post("/api/search", json={
                "query": "synthetic topic",
                "people": ["person-1"],
                "limit": 1,
            })
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertEqual(payload["widened_to"], 500)
        self.assertTrue(payload["limited_to_top"])
        self.assertEqual(payload["hits"][0]["people"][0]["name"], "Synthetic Person")
        self.assertNotIn("match_score", payload["hits"][0])
        self.assertEqual(
            [call.args[3] for call in self.app.state.digup.search_candidates.await_args_list],
            [120, 500],
        )
        with connect(self.face_config) as connection:
            audit = connection.execute(
                "SELECT action,details FROM face_audit ORDER BY id DESC LIMIT 1"
            ).fetchone()
        self.assertEqual(audit["action"], "person_search")
        self.assertIn("person-1", audit["details"])

    def test_person_only_gallery_uses_read_only_index_and_registers_authorized_handle(self) -> None:
        self.app.state.digup.search_candidates = AsyncMock(
            side_effect=AssertionError("person-only search must not call DigUp search")
        )
        with self._client() as client:
            response = client.post("/api/search", json={"people": ["person-1"]})
            self.assertEqual(response.status_code, 200, response.text)
            payload = response.json()
            self.assertEqual(payload["total"], 1)
            handle = payload["hits"][0]["id"]
            overlay = client.get(f"/api/media/{handle}/faces")
        self.assertEqual(overlay.status_code, 200, overlay.text)
        face = overlay.json()["faces"][0]
        self.assertEqual(face["name"], "Synthetic Person")
        self.assertEqual(face["bbox"], [0.1, 0.2, 0.3, 0.4])
        self.assertNotIn("score", face)
        self.assertNotIn("embedding", face)

    def test_search_people_options_expose_only_eligible_names_to_reviewers(self) -> None:
        with connect(self.face_config) as connection:
            connection.execute(
                "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                "VALUES('person-2','Former Person','former person','former','consented','now')"
            )
            connection.execute(
                "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                "VALUES('person-3','Pending Person','pending person','active','pending','now')"
            )
        with self._client() as client:
            response = client.get("/api/faces/search-people")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {
            "people": [{"id": "person-1", "display_name": "Synthetic Person"}],
        })

    def test_search_people_options_reject_employee_role(self) -> None:
        with TestClient(self.app, base_url="https://testserver") as client:
            client.cookies.set(SESSION_COOKIE, self.employee_cookie)
            response = client.get("/api/faces/search-people")
        self.assertEqual(response.status_code, 403)

    def test_person_gallery_date_filter_uses_media_modified_time(self) -> None:
        with self._client() as client:
            response = client.post("/api/search", json={
                "people": ["person-1"],
                "modified_from": "2000-01-01",
                "modified_to": "2000-01-02",
            })
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["hits"], [])
        self.assertEqual(response.json()["total"], 0)

    def test_reject_search_match_updates_detection_and_audits_reviewer(self) -> None:
        with self._client() as client:
            gallery = client.post("/api/search", json={"people": ["person-1"]})
            self.assertEqual(gallery.status_code, 200, gallery.text)
            handle = gallery.json()["hits"][0]["id"]
            csrf = client.get("/auth/session").headers["x-csrf-token"]
            response = client.post(
                f"/api/media/{handle}/faces/person-1/reject",
                headers={"origin": "https://testserver", "x-csrf-token": csrf},
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"rejected": True, "count": 1})
        with connect(self.face_config) as connection:
            detection = connection.execute(
                "SELECT status,reviewed_by FROM detections WHERE id='detection-1'"
            ).fetchone()
            audit = connection.execute(
                "SELECT action,target_person_id,details FROM face_audit "
                "WHERE action='search_match.rejected'"
            ).fetchone()
        self.assertEqual(detection["status"], "rejected")
        self.assertEqual(detection["reviewed_by"], "reviewer")
        self.assertEqual(audit["target_person_id"], "person-1")
        self.assertIn('"detection_count":1', audit["details"])

    def test_reject_search_match_requires_reviewer_role(self) -> None:
        with self._client() as reviewer:
            gallery = reviewer.post("/api/search", json={"people": ["person-1"]})
        handle = gallery.json()["hits"][0]["id"]
        with TestClient(self.app, base_url="https://testserver") as employee:
            employee.cookies.set(SESSION_COOKIE, self.employee_cookie)
            csrf = employee.get("/auth/session").headers["x-csrf-token"]
            response = employee.post(
                f"/api/media/{handle}/faces/person-1/reject",
                headers={"origin": "https://testserver", "x-csrf-token": csrf},
            )
        self.assertEqual(response.status_code, 403)
        with connect(self.face_config) as connection:
            status = connection.execute(
                "SELECT status FROM detections WHERE id='detection-1'"
            ).fetchone()["status"]
        self.assertEqual(status, "confirmed")

    def test_review_queue_returns_safe_media_handle_and_records_human_decision(self) -> None:
        self._insert_review_detection()
        with self._client() as client:
            queued = client.get("/api/faces/review")
            self.assertEqual(queued.status_code, 200, queued.text)
            payload = queued.json()
            self.assertEqual(payload["total"], 1)
            item = payload["detections"][0]
            self.assertEqual(item["person_name"], "Synthetic Person")
            self.assertEqual(item["kind"], "image")
            self.assertNotIn("path", item)
            self.assertNotIn("score", item)
            self.assertNotIn("embedding", item)
            csrf = client.get("/auth/session").headers["x-csrf-token"]
            response = client.post(
                "/api/faces/review/review-detection-1",
                json={"action": "confirm", "reason": "Synthetic review"},
                headers={"origin": "https://testserver", "x-csrf-token": csrf},
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["reference_added"])
        with connect(self.face_config) as connection:
            review = connection.execute(
                "SELECT status,reviewed_by,reason,reviewed_at FROM review "
                "WHERE detection_id='review-detection-1'"
            ).fetchone()
        self.assertEqual(review["status"], "confirmed")
        self.assertEqual(review["reviewed_by"], "reviewer")
        self.assertEqual(review["reason"], "Synthetic review")
        self.assertIsNotNone(review["reviewed_at"])

    def test_calibration_controls_are_admin_only(self) -> None:
        with self._client() as reviewer:
            response = reviewer.get("/api/faces/calibration")
        self.assertEqual(response.status_code, 403)
        with TestClient(self.app, base_url="https://testserver") as admin:
            admin.cookies.set(SESSION_COOKIE, self.admin_cookie)
            response = admin.get("/api/faces/calibration")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(response.json()["can_enable_auto_accept"])

    def test_plain_search_does_not_touch_face_database(self) -> None:
        self.app.state.faces.audit_person_search = Mock(
            side_effect=AssertionError("plain search must not access the face database")
        )
        self.app.state.digup.search_candidates = AsyncMock(return_value=self._raw_search())
        with self._client() as client:
            response = client.post("/api/search", json={"query": "synthetic topic"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(set(response.json()), {
            "query", "mode", "meaning", "strong", "timings_ms", "warning", "total", "hits",
        })
        self.app.state.faces.audit_person_search.assert_not_called()

    def test_people_search_fails_soft_when_face_service_is_disabled(self) -> None:
        self.app.state.faces = None
        self.app.state.digup.search_candidates = AsyncMock(return_value=self._raw_search())
        with self._client() as client:
            response = client.post("/api/search", json={
                "query": "synthetic topic",
                "people": ["person-1"],
            })
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("People filtering is unavailable", response.json()["warning"])
        self.assertEqual(len(response.json()["hits"]), 1)

    def test_person_search_requires_review_or_admin_role(self) -> None:
        with TestClient(self.app, base_url="https://testserver") as client:
            client.cookies.set(SESSION_COOKIE, self.employee_cookie)
            response = client.post("/api/search", json={
                "query": "synthetic topic",
                "people": ["person-1"],
            })
        self.assertEqual(response.status_code, 403)

    def test_person_search_rate_limit_is_enforced(self) -> None:
        with patch("app.api.routes.archive.check_rate_limit", return_value=False):
            with self._client() as client:
                response = client.post("/api/search", json={
                    "query": "synthetic topic",
                    "people": ["person-1"],
                })
        self.assertEqual(response.status_code, 429)


if __name__ == "__main__":
    unittest.main()
