from __future__ import annotations

import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

from app.core.engine_config import EngineSettings
from app.faces.adapter import DetectedFace
from app.faces.config import FacesConfig
from app.faces.db import initialize as init_db
from app.faces.enrollment import _IMAGE_EXTENSIONS, _MAX_PHOTO_BYTES, _filter_enrollment_detections
from app.faces.enrollment_watcher import EnrollmentWatcher
from app.faces.scanner import ScanSafetyError, _canonical_root_pairs, _write_scan_state
from app.faces.search import verified_search_roots
from app.faces.service import FaceService
from app.indexing.watcher import FolderWatcher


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

    def test_enrollment_filters_low_confidence_noise_and_tiny_background_face(self) -> None:
        config = FacesConfig(
            data_dir=self.tmp / "faces",
            model_dir=self.tmp / "models",
            encryption_key=b"k" * 32,
            min_face_size=80,
            min_detector_score=0.8,
        )
        primary = DetectedFace(bbox=(100.0, 100.0, 220.0, 220.0), landmarks=(), score=0.95)
        floor_noise = DetectedFace(bbox=(10.0, 10.0, 40.0, 40.0), landmarks=(), score=0.22)
        tiny_bg = DetectedFace(bbox=(12.0, 12.0, 32.0, 32.0), landmarks=(), score=0.86)
        second_person = DetectedFace(bbox=(360.0, 100.0, 200.0, 200.0), landmarks=(), score=0.91)

        self.assertEqual(
            _filter_enrollment_detections((primary, floor_noise), config),
            (primary,),
        )
        self.assertEqual(
            _filter_enrollment_detections((primary, tiny_bg), config),
            (primary,),
        )
        self.assertEqual(
            _filter_enrollment_detections((primary, second_person), config),
            (primary, second_person),
        )
        weak = DetectedFace(bbox=(100.0, 100.0, 140.0, 140.0), landmarks=(), score=0.45)
        self.assertEqual(
            _filter_enrollment_detections((weak, floor_noise), config),
            (weak,),
        )

    def test_monitor_scan_preserves_clean_safety_pause_message(self) -> None:
        config = FacesConfig(
            data_dir=self.tmp / "faces-mon",
            model_dir=self.tmp / "models-mon",
            encryption_key=b"k" * 32,
        )
        init_db(config)
        service = FaceService(config=config)
        _write_scan_state(
            config,
            {
                "job_id": "job-1",
                "state": "paused",
                "message": "No consented, active enrollment references match this model",
                "done": 0,
                "total": 0,
                "detections": 0,
                "errors": 1,
                "finished_at": "2026-12-01T10:00:00+00:00",
            },
        )

        class _DoneProcess:
            def poll(self):
                return 0

            def wait(self):
                return 0

        asyncio.run(service._monitor_scan(_DoneProcess(), "job-1"))  # type: ignore[arg-type]
        state = service._scan_state()
        self.assertEqual(state["state"], "paused")
        self.assertEqual(
            state["message"],
            "No consented, active enrollment references match this model",
        )

    def test_overlapping_and_duplicate_roots_canonicalize_to_outermost(self) -> None:
        parent = self.tmp / "archive_root"
        nested = parent / "nested_events"
        disjoint = self.tmp / "other_root"
        nested.mkdir(parents=True)
        disjoint.mkdir()

        pairs = _canonical_root_pairs((parent, nested, parent, disjoint))
        resolved = tuple(r for _, r in pairs)
        self.assertEqual(resolved, (parent.resolve(), disjoint.resolve()))

        settings = EngineSettings(
            executable=self.tmp / "digup",
            index_dir=self.tmp / "index",
            model_dir=self.tmp / "models",
            roots=(parent, nested, parent, disjoint),
        )
        search_roots = tuple(r for r, _ in verified_search_roots(settings))
        self.assertEqual(search_roots, (parent.resolve(), disjoint.resolve()))

    def test_disconnected_drive_is_skipped_when_other_root_is_online(self) -> None:
        online = self.tmp / "local_photos"
        online.mkdir()
        disconnected = self.tmp / "unplugged_ssd"

        pairs = _canonical_root_pairs((online, disconnected))
        self.assertEqual(tuple(r for _, r in pairs), (online.resolve(),))

        with self.assertRaises(ScanSafetyError):
            _canonical_root_pairs((disconnected,))

    def test_folder_watcher_triggers_reconnect_callback_when_drive_returns(self) -> None:
        online = self.tmp / "local_media"
        drive = self.tmp / "external_drive"
        offline_tmp = self.tmp / "external_drive_offline"
        online.mkdir()
        drive.mkdir()
        (drive / "event.jpg").write_bytes(b"photo")

        settings = EngineSettings(
            executable=self.tmp / "digup",
            index_dir=self.tmp / "index",
            model_dir=self.tmp / "models",
            roots=(online, drive),
        )
        sync_cb = AsyncMock()
        reconnect_cb = AsyncMock()
        watcher = FolderWatcher(
            lambda: settings,
            sync_cb,
            on_roots_reconnected=reconnect_cb,
        )

        # Baseline poll: both roots online
        self.assertFalse(asyncio.run(watcher.poll_once()))
        sync_cb.assert_not_awaited()
        reconnect_cb.assert_not_awaited()

        # Disconnect external drive: no false trigger
        drive.rename(offline_tmp)
        self.assertFalse(asyncio.run(watcher.poll_once()))
        sync_cb.assert_not_awaited()
        reconnect_cb.assert_not_awaited()

        # Reconnect external drive with identical files: triggers both sync & face scan
        offline_tmp.rename(drive)
        self.assertTrue(asyncio.run(watcher.poll_once()))
        sync_cb.assert_awaited_once()
        reconnect_cb.assert_awaited_once()

    def test_enrollment_source_separation_skips_disconnected_drive_when_another_is_online(self) -> None:
        online = self.tmp / "online_archive"
        online.mkdir()
        disconnected = self.tmp / "unplugged_archive"
        enrollment = self.tmp / "enroll_people"
        enrollment.mkdir()

        class _StubSettings:
            def engine_settings(self_inner):
                return EngineSettings(
                    executable=self.tmp / "digup",
                    index_dir=self.tmp / "index",
                    model_dir=self.tmp / "models",
                    roots=(online, disconnected),
                )

        config = FacesConfig(
            data_dir=self.tmp / "faces-sep",
            model_dir=self.tmp / "models-sep",
            encryption_key=b"k" * 32,
        )
        service = FaceService(config=config, settings_service=_StubSettings())
        result = service._validate_source_separation(
            enrollment.resolve(),
            volume_path=self.tmp.resolve(),
            label="tmp",
        )
        self.assertIsNone(result)

    def test_enrollment_supports_raw_and_large_hd_portraits(self) -> None:
        from app.faces.enrollment import _MAX_RAW_PHOTO_BYTES
        from app.faces.scanner import _MAX_IMAGE_BYTES

        for ext in (".cr2", ".cr3", ".nef", ".arw", ".dng", ".tif", ".tiff"):
            self.assertIn(ext, _IMAGE_EXTENSIONS)
        self.assertEqual(_MAX_PHOTO_BYTES, 128 * 1024 * 1024)
        self.assertEqual(_MAX_IMAGE_BYTES, 128 * 1024 * 1024)
        self.assertGreaterEqual(_MAX_RAW_PHOTO_BYTES, 10 * 1024 * 1024 * 1024)

    def test_download_models_arcface_l_extracts_only_detector_and_recognizer(self) -> None:
        import hashlib
        import io
        import zipfile
        from app.faces.models import download_models

        det_bytes = b"det10g-onnx-payload"
        rec_bytes = b"w600k-r50-onnx-payload"
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("buffalo_l/det_10g.onnx", det_bytes)
            zf.writestr("buffalo_l/w600k_r50.onnx", rec_bytes)
            zf.writestr("buffalo_l/genderage.onnx", b"must-not-be-extracted")
            zf.writestr("../escape.onnx", b"must-not-escape")
        zip_bytes = buf.getvalue()

        manifest = {
            "model_id": "insightface-buffalo-l-scrfd10g-w600k-r50",
            "archive": {
                "url": "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip",
                "sha256": hashlib.sha256(zip_bytes).hexdigest(),
                "size": len(zip_bytes),
            },
            "detector": {
                "filename": "det_10g.onnx",
                "sha256": hashlib.sha256(det_bytes).hexdigest(),
                "size": len(det_bytes),
            },
            "recognizer": {
                "filename": "w600k_r50.onnx",
                "sha256": hashlib.sha256(rec_bytes).hexdigest(),
                "size": len(rec_bytes),
            },
        }

        class _FakeResp(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *args):
                self.close()

        model_dir = self.tmp / "arcface_models"
        det_path, rec_path = download_models(
            model_dir,
            manifest=manifest,
            profile="arcface_l",
            opener=lambda _url, timeout=60: _FakeResp(zip_bytes),
        )
        self.assertEqual(det_path.read_bytes(), det_bytes)
        self.assertEqual(rec_path.read_bytes(), rec_bytes)
        self.assertFalse((model_dir / "genderage.onnx").exists())
        self.assertFalse((self.tmp / "escape.onnx").exists())

    def test_select_ort_providers_prefers_cuda_then_coreml_then_cpu(self) -> None:
        from app.faces.adapter import _select_ort_providers

        self.assertEqual(
            _select_ort_providers(["CUDAExecutionProvider", "CPUExecutionProvider"]),
            ["CUDAExecutionProvider", "CPUExecutionProvider"],
        )
        # CoreML fails on dynamic-shape SCRFD at det_size=1024 so CPU is default on macOS unless overridden
        self.assertEqual(
            _select_ort_providers(["CoreMLExecutionProvider", "CPUExecutionProvider"]),
            ["CPUExecutionProvider"],
        )
        self.assertEqual(
            _select_ort_providers(
                ["CoreMLExecutionProvider", "CPUExecutionProvider"],
                override="CoreMLExecutionProvider",
            ),
            ["CoreMLExecutionProvider", "CPUExecutionProvider"],
        )
        self.assertEqual(
            _select_ort_providers(["CUDAExecutionProvider", "CPUExecutionProvider"], override="cpu"),
            ["CPUExecutionProvider"],
        )

    def test_vectorized_match_person_uses_centroid_and_handles_edge_cases(self) -> None:
        from app.faces.scanner import _match_person

        refs = [
            ("p1", (0.8, 0.6, 0.0)),
            ("p1", (0.8, -0.6, 0.0)),
            ("p2", (0.0, 0.0, 1.0)),
        ]
        person_id, score, runner_up = _match_person((1.0, 0.0, 0.0), refs, default_minimum=0.40)
        self.assertEqual(person_id, "p1")
        self.assertGreater(score, 0.99)
        self.assertAlmostEqual(runner_up, 0.0, places=4)

        self.assertEqual(_match_person((0.0, 0.0, 0.0), refs, default_minimum=0.40)[0], None)
        self.assertEqual(_match_person((1.0, 0.0, 0.0), [], default_minimum=0.40), (None, -1.0, -1.0))

    def test_enrollment_accepts_flat_named_photos_and_dominant_portrait_face(self) -> None:
        from PIL import Image
        from app.faces.adapter import FakeAdapter
        from app.faces.enrollment import prepare_enrollment

        enroll_dir = self.tmp / "flat_enroll"
        enroll_dir.mkdir()
        img = Image.new("RGB", (400, 400), color=(120, 130, 140))
        img.save(enroll_dir / "Priya Nair.jpg")

        face = DetectedFace(
            bbox=(80.0, 80.0, 220.0, 220.0),
            landmarks=(140.0, 150.0, 220.0, 150.0, 180.0, 190.0, 150.0, 230.0, 210.0, 230.0),
            score=0.95,
        )
        bg_face = DetectedFace(
            bbox=(10.0, 10.0, 90.0, 90.0),
            landmarks=(30.0, 35.0, 70.0, 35.0, 50.0, 55.0, 35.0, 75.0, 65.0, 75.0),
            score=0.88,
        )
        config = FacesConfig(
            data_dir=self.tmp / "faces_flat",
            model_dir=self.tmp / "models_flat",
            encryption_key=b"k" * 32,
            min_sharpness=0.0,
        )
        prepared = prepare_enrollment(
            enroll_dir,
            root_identity="flat-root",
            config=config,
            adapter=FakeAdapter((face, bg_face), (1.0, 0.0, 0.0)),
        )
        self.assertEqual([p["display_name"] for p in prepared.people], ["Priya Nair"])
        self.assertEqual(prepared.people[0]["usable_photos"], 1)

    def test_reset_face_data_clears_enrollments_and_keeps_faces_enabled(self) -> None:
        from app.faces.db import connect

        config = FacesConfig(
            data_dir=self.tmp / "faces_reset",
            model_dir=self.tmp / "models_reset",
            encryption_key=b"k" * 32,
        )
        init_db(config)
        with connect(config) as conn:
            conn.execute(
                "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                "VALUES('p1','Priya Nair','priya nair','active','lawful_basis','now')"
            )
            conn.commit()
        service = FaceService(config=config)
        service.database_path = config.data_dir / "faces.sqlite"
        result = asyncio.run(service.reset_face_data(actor_user_id="admin-1", request_id="req-1"))
        self.assertEqual(result, {"reset": True, "cleared_people": 1, "cleared_media": 0})
        self.assertTrue(service.is_enabled())
        with connect(config) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM people").fetchone()[0], 0)

    def test_watched_enrollment_root_persists_across_clear_pending_and_clears_on_reset(self) -> None:
        config = FacesConfig(
            data_dir=self.tmp / "faces_watch",
            model_dir=self.tmp / "models_watch",
            encryption_key=b"k" * 32,
        )
        init_db(config)
        service = FaceService(config=config)
        service.database_path = config.data_dir / "faces.sqlite"
        service._save_pending_enrollment(
            root_id="r1",
            relative_path="employees",
            actor_user_id="admin-1",
            root_path=self.employees_dir,
        )
        service._clear_pending_enrollment()
        self.assertEqual(service.get_watched_enrollment_root(), self.employees_dir)

        asyncio.run(service.reset_face_data(actor_user_id="admin-1", request_id="req-2"))
        self.assertIsNone(service.get_watched_enrollment_root())

    def test_people_directory_counts_images_videos_and_returns_avatar(self) -> None:
        from app.faces.crypto import FaceCrypto
        from app.faces.db import connect

        config = FacesConfig(
            data_dir=self.tmp / "faces_dir",
            model_dir=self.tmp / "models_dir",
            encryption_key=b"k" * 32,
        )
        init_db(config)
        crypto = FaceCrypto(config.encryption_key)
        crop_bytes = b"\xff\xd8\xff\xe0fake-jpeg"
        enc_crop = crypto.encrypt(crop_bytes, associated_data=b"crop:img-1")
        with connect(config) as conn:
            conn.execute(
                "INSERT INTO people(id,display_name,normalized_name,employee_id,status,consent_state,created_at) "
                "VALUES('p1','Priya Nair','priya nair','EMP-42','active','lawful_basis','now')"
            )
            conn.execute(
                "INSERT INTO enrollment_images(id,person_id,relative_path,sha256,quality,crop,model_id,accepted,created_at) "
                "VALUES('img-1','p1','p1.jpg','abc','{}',?,'m1',1,'now')",
                (enc_crop,),
            )
            conn.execute(
                "INSERT INTO media_files(id,root_id,relative_path,size,mtime_ns,kind,pipeline_version,status) "
                "VALUES('m-img','r1','a.jpg',100,1,'image','v1','done'),"
                "('m-vid','r1','b.mp4',200,2,'video','v1','done')"
            )
            conn.execute(
                "INSERT INTO detections(id,media_id,bbox,det_score,quality,person_id,match_score,status,model_id,created_at) "
                "VALUES('d1','m-img','[0,0,1,1]',0.9,'{}','p1',0.8,'auto','m1','now'),"
                "('d2','m-vid','[0,0,1,1]',0.9,'{}','p1',0.8,'confirmed','m1','now')"
            )
            conn.commit()

        service = FaceService(config=config)
        directory = service.list_people_directory()
        self.assertEqual(len(directory), 1)
        self.assertEqual(directory[0]["display_name"], "Priya Nair")
        self.assertEqual(directory[0]["image_count"], 1)
        self.assertEqual(directory[0]["video_count"], 1)
        self.assertEqual(directory[0]["total_appearances"], 2)
        self.assertTrue(directory[0]["has_avatar"])
        self.assertEqual(service.get_person_avatar("p1"), crop_bytes)


if __name__ == "__main__":
    unittest.main()
