from __future__ import annotations

import asyncio
import base64
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app.auth.authorization import AuthenticatedSession, active_session
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.faces.adapter import DetectedFace, FakeAdapter
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto
from app.faces.db import connect
from app.faces.enrollment import EnrollmentError, normalize_name, parse_folder_name, prepare_enrollment
from app.faces.service import EnrollmentConflict, EnrollmentUnavailable, FaceService
from app.main import create_app
from app.settings.browser import DirectoryBrowser
from app.settings.service import SettingsService


_FACE = DetectedFace(
    bbox=(30.0, 25.0, 90.0, 100.0),
    landmarks=(55.0, 55.0, 95.0, 55.0, 75.0, 68.0),
    score=0.99,
)


class FaceEnrollmentTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _write_synthetic_image(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        pixels = np.random.default_rng(17).integers(0, 256, (180, 180, 3), dtype=np.uint8)
        Image.fromarray(pixels, "RGB").save(path, format="PNG")

    def _settings(self, *, source_roots: tuple[Path, ...] = ()):
        browser = DirectoryBrowser(
            volumes_dir=self.root / "not-mounted",
            home=self.root / "home",
            test_volumes=((self.root, "Synthetic test files"),),
        )
        engine = EngineSettings(
            executable=self.root / "disposable-digup",
            index_dir=self.root / "disposable-index",
            model_dir=self.root / "disposable-models",
            roots=source_roots,
        )
        return engine, SettingsService(
            engine,
            path=self.root / "settings.json",
            browser=browser,
        )

    def _service(self, *, source_roots: tuple[Path, ...] = ()):
        engine, settings = self._settings(source_roots=source_roots)
        directory = self.root / "face-data"
        config = FacesConfig(
            directory,
            directory / "models",
            b"f" * 32,
            min_face_size=32,
            min_sharpness=0,
            min_detector_score=0.5,
            same_person_min_similarity=0.3,
            duplicate_warning_similarity=0.9,
        )
        service = FaceService(
            config,
            settings_service=settings,
            adapter=FakeAdapter((_FACE,), (1.0, 0.0, 0.0)),
        )
        service.initialize()
        return service, settings, engine

    def _preview(self, service: FaceService, settings: SettingsService, relative_path: str):
        async def run():
            volume = settings.volumes()[0]
            started = await service.start_enrollment(
                root_id=volume["ref"],
                relative_path=relative_path,
                actor_user_id="admin",
            )
            for _ in range(200):
                job = service.get_job(started["id"], "admin")
                if job["state"] not in {"queued", "running"}:
                    return job
                await asyncio.sleep(0.01)
            self.fail("Synthetic enrollment preview did not finish")

        return asyncio.run(run())

    def test_name_parser_normalizes_unicode_order_and_employee_suffix(self) -> None:
        self.assertEqual(normalize_name("Jose\u0301,   Ana"), "Ana José")
        self.assertEqual(parse_folder_name("Ana Lopez__EMP123"), ("Ana Lopez", "EMP123"))
        self.assertEqual(parse_folder_name("Lopez, Ana"), ("Ana Lopez", None))

    def test_preview_uses_people_csv_and_flags_duplicate_names_without_ids(self) -> None:
        root = self.root / "enrollment"
        first = root / "staff-one"
        second = root / "staff-two"
        self._write_synthetic_image(first / "one.png")
        self._write_synthetic_image(second / "two.png")
        (root / "people.csv").write_text(
            "folder,display_name,employee_id\nstaff-one,Same Name,\nstaff-two,Same Name,\n",
            encoding="utf-8",
        )
        service, settings, _ = self._service()
        job = self._preview(service, settings, "enrollment")
        self.assertEqual(job["state"], "ready")
        self.assertEqual([person["display_name"] for person in job["people"]], ["Same Name", "Same Name"])
        self.assertTrue(all("name_collision_requires_employee_id" in person["issues"]
                            for person in job["people"]))
        self.assertEqual([person["photos"][0]["status"] for person in job["people"]], ["ok", "ok"])
        with self.assertRaisesRegex(EnrollmentError, "Resolve repeated names"):
            service.apply_enrollment(
                job_id=job["id"],
                actor_user_id="admin",
                request_id="collision-rejected",
                edits=[],
            )
        result = service.apply_enrollment(
            job_id=job["id"],
            actor_user_id="admin",
            request_id="collision-resolved",
            edits=[
                {"folder": "staff-one", "employee_id": "EMP-1"},
                {"folder": "staff-two", "employee_id": "EMP-2"},
            ],
        )
        self.assertEqual(result["people_created"], 2)

    def test_preview_blocks_indexed_source_and_offers_existing_exclusion_reference(self) -> None:
        indexed_root = self.root / "indexed"
        enrollment_root = indexed_root / "staff"
        self._write_synthetic_image(enrollment_root / "Priya" / "photo.png")
        service, settings, _ = self._service(source_roots=(indexed_root,))
        volume = settings.volumes()[0]

        async def start():
            return await service.start_enrollment(
                root_id=volume["ref"],
                relative_path="indexed/staff",
                actor_user_id="admin",
            )

        with self.assertRaises(EnrollmentConflict) as raised:
            asyncio.run(start())
        self.assertEqual(raised.exception.action, "add_exclusion")
        self.assertIsNotNone(raised.exception.directory_ref)
        settings.add_exclusion(raised.exception.directory_ref, section="folders")
        job = self._preview(service, settings, "indexed/staff")
        self.assertEqual(job["state"], "ready")

    def test_preview_rejects_traversal_and_pauses_when_source_is_unavailable(self) -> None:
        service, settings, _ = self._service()
        volume = settings.volumes()[0]

        async def traversal():
            return await service.start_enrollment(
                root_id=volume["ref"],
                relative_path="../outside",
                actor_user_id="admin",
            )

        with self.assertRaises(EnrollmentError):
            asyncio.run(traversal())

        unavailable = self.root / "missing-source"
        service, settings, _ = self._service(source_roots=(unavailable,))

        async def unavailable_source():
            current_volume = settings.volumes()[0]
            return await service.start_enrollment(
                root_id=current_volume["ref"],
                relative_path=".",
                actor_user_id="admin",
            )

        with self.assertRaises(EnrollmentUnavailable):
            asyncio.run(unavailable_source())

    def test_apply_is_idempotent_and_stores_only_encrypted_crops_and_embeddings(self) -> None:
        folder = "Priya Sharma__EMP123"
        photo_path = self.root / "enrollment" / folder / "profile.png"
        self._write_synthetic_image(photo_path)
        service, settings, _ = self._service()
        job = self._preview(service, settings, "enrollment")
        self.assertEqual(job["state"], "ready")
        person = job["people"][0]
        photo = person["photos"][0]
        self.assertEqual(photo["status"], "ok")
        edit = {
            "folder": folder,
            "consent_state": "consented",
            "consent_at": "2025-01-01T00:00:00+00:00",
            "notice_version": "synthetic-test-v1",
        }
        first = service.apply_enrollment(
            job_id=job["id"], actor_user_id="admin", request_id="request-1", edits=[edit]
        )
        second = service.apply_enrollment(
            job_id=job["id"], actor_user_id="admin", request_id="request-2", edits=[edit]
        )
        self.assertEqual(first, second)
        self.assertEqual(first["photos_stored"], 1)

        with connect(service.config) as connection:
            row = connection.execute(
                "SELECT id,embedding,crop,accepted FROM enrollment_images"
            ).fetchone()
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM people").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM enrollment_images").fetchone()[0], 1)
            self.assertEqual(connection.execute(
                "SELECT COUNT(*) FROM face_audit WHERE action='enrollment.applied'"
            ).fetchone()[0], 1)
        self.assertTrue(row["accepted"])
        self.assertNotIn((1.0).hex().encode(), row["embedding"])
        crypto = FaceCrypto(service.config.encryption_key)
        self.assertEqual(
            crypto.decrypt(row["embedding"], associated_data=f"embedding:{row['id']}".encode()),
            np.asarray([1.0, 0.0, 0.0], dtype="<f4").tobytes(),
        )
        self.assertTrue(service.get_crop(photo["crop_id"]).startswith(b"\xff\xd8"))
        self.assertNotEqual(row["crop"][:5], b"\xff\xd8")
        notice = service.set_notice(
            text="Synthetic notice",
            actor_user_id="admin",
            request_id="notice-request",
        )
        self.assertEqual(notice, "Synthetic notice")
        person_id = service.list_people()[0]["id"]
        updated = service.update_person(
            person_id=person_id,
            actor_user_id="admin",
            request_id="opt-out-request",
            changes={"consent_state": "opted_out"},
        )
        self.assertEqual(updated["status"], "opted_out")
        self.assertEqual(updated["reference_count"], 0)
        with connect(service.config) as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM enrollment_images").fetchone()[0], 0)
            self.assertEqual(connection.execute(
                "SELECT COUNT(*) FROM face_audit WHERE action='people.notice.updated'"
            ).fetchone()[0], 1)

    def test_opted_out_enrollment_never_leaves_reference_or_source_records(self) -> None:
        folder = "Synthetic Opt Out"
        self._write_synthetic_image(self.root / "enrollment" / folder / "photo.png")
        service, settings, _ = self._service()
        job = self._preview(service, settings, "enrollment")

        result = service.apply_enrollment(
            job_id=job["id"],
            actor_user_id="admin",
            request_id="opted-out-enrollment",
            edits=[{"folder": folder, "status": "opted_out"}],
        )

        self.assertEqual(result["photos_stored"], 0)
        with connect(service.config) as connection:
            person = connection.execute(
                "SELECT status,consent_state FROM people"
            ).fetchone()
            self.assertEqual((person["status"], person["consent_state"]), ("opted_out", "opted_out"))
            self.assertEqual(connection.execute(
                "SELECT COUNT(*) FROM enrollment_images"
            ).fetchone()[0], 0)
            self.assertEqual(connection.execute(
                "SELECT COUNT(*) FROM enrollment_sources"
            ).fetchone()[0], 0)

    def test_preview_route_requires_csrf_and_never_returns_absolute_paths(self) -> None:
        enrollment = self.root / "enrollment"
        self._write_synthetic_image(enrollment / "Person" / "photo.png")
        engine, settings_service = self._settings()
        face_dir = self.root / "route-face-data"
        settings = Settings(None, None, None, None, 43200, True, "https://testserver")
        with patch.dict(os.environ, {
            "IIHS_FACES_ENABLED": "true",
            "IIHS_FACES_KEY": base64.b64encode(b"r" * 32).decode(),
            "IIHS_FACES_DIR": str(face_dir),
        }):
            application = create_app(
                settings,
                str(self.root / "auth.sqlite"),
                engine_settings=engine,
                settings_service=settings_service,
                face_adapter=FakeAdapter((_FACE,), (1.0, 0.0, 0.0)),
            )
        actor = AuthenticatedSession("admin", "session", "ADMIN", "", "", "csrf-test", False)
        application.dependency_overrides[active_session] = lambda: actor
        volume = settings_service.volumes()[0]
        with TestClient(application, base_url="https://testserver") as client:
            no_csrf = client.post(
                "/api/faces/enrollment/preview",
                headers={"origin": "https://testserver"},
                json={"root_id": volume["ref"], "relative_path": "enrollment"},
            )
            self.assertEqual(no_csrf.status_code, 403)
            response = client.post(
                "/api/faces/enrollment/preview",
                headers={"origin": "https://testserver", "x-csrf-token": "csrf-test"},
                json={"root_id": volume["ref"], "relative_path": "enrollment"},
            )
            self.assertEqual(response.status_code, 202)
            self.assertNotIn(str(self.root), response.text)

    def test_media_scan_routes_require_csrf_and_keep_status_role_gated(self) -> None:
        engine, settings_service = self._settings(source_roots=(self.root,))
        face_dir = self.root / "scan-route-face-data"
        settings = Settings(None, None, None, None, 43200, True, "https://testserver")
        with patch.dict(os.environ, {
            "IIHS_FACES_ENABLED": "true",
            "IIHS_FACES_KEY": base64.b64encode(b"s" * 32).decode(),
            "IIHS_FACES_DIR": str(face_dir),
        }):
            application = create_app(
                settings,
                str(self.root / "scan-route-auth.sqlite"),
                engine_settings=engine,
                settings_service=settings_service,
                face_adapter=FakeAdapter((_FACE,), (1.0, 0.0, 0.0)),
            )
        service = application.state.faces
        service.start_scan = AsyncMock(return_value={
            "state": "queued", "done": 0, "total": 0, "detections": 0, "errors": 0,
        })
        actor = AuthenticatedSession("admin", "session", "ADMIN", "", "", "csrf-test", False)
        application.dependency_overrides[active_session] = lambda: actor
        headers = {"origin": "https://testserver", "x-csrf-token": "csrf-test"}
        with TestClient(application, base_url="https://testserver") as client:
            no_csrf = client.post("/api/faces/scan", json={"rescan_all": True})
            accepted = client.post("/api/faces/scan", headers=headers, json={"rescan_all": True})
            invalid = client.post(
                "/api/faces/scan",
                headers=headers,
                json={"person_id": "person-1", "rescan_all": True},
            )
            status = client.get("/api/faces/scan")
        self.assertEqual(no_csrf.status_code, 403)
        self.assertEqual(accepted.status_code, 202)
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(status.status_code, 200)
        service.start_scan.assert_awaited_once_with(person_id=None, rescan_all=True)

    def test_preview_handles_no_face_and_multiple_faces_without_crashing(self) -> None:
        enrollment = self.root / "enrollment-edge"
        self._write_synthetic_image(enrollment / "Asha Rao" / "none.png")
        self._write_synthetic_image(enrollment / "Bala Nair" / "multi.png")
        for label, detections, expected_status in (
            ("no_face", (), "no_face"),
            ("multiple", (_FACE, _FACE), "multiple_faces"),
        ):
            with self.subTest(label=label):
                prepared = prepare_enrollment(
                    enrollment,
                    root_identity="root-edge",
                    config=FacesConfig(
                        data_dir=self.root / "faces-edge",
                        model_dir=self.root / "faces-edge" / "models",
                        encryption_key=b"k" * 32,
                    ),
                    adapter=FakeAdapter(detections, (1.0, 0.0, 0.0)),
                )
                statuses = [
                    photo["status"]
                    for person in prepared.people
                    for photo in person["photos"]
                ]
                self.assertEqual(statuses, [expected_status, expected_status])
                for prepared_photo in prepared.photos.values():
                    self.assertIsNone(prepared_photo.quality["lighting_mean"])
                    self.assertIsNone(prepared_photo.quality["lighting_std"])
