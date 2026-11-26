from __future__ import annotations

import hashlib
import json
import multiprocessing
import os
import shutil
import sqlite3
import struct
import subprocess
import tempfile
import threading
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

from app.core.engine_config import EngineSettings
from app.faces.adapter import DetectedFace, FakeAdapter
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto
from app.faces.db import connect, initialize
from app.faces.scanner import (
    ScanAlreadyClaimed,
    _claim_scan,
    _video_frames,
    scan_index,
    set_worker_priority,
)


_FACE = DetectedFace((24.0, 24.0, 80.0, 80.0), (), 0.99)
_FFMPEG = shutil.which("ffmpeg")


def _run_isolated_scan(
    config, settings, adapter, control_path, parent_pid, job_id, result_path,
    use_real_priority=False,
):
    if use_real_priority:
        priority_lowered = set_worker_priority(config)
    else:
        priority_lowered = set_worker_priority(
            config,
            nice_fn=lambda increment: increment,
            current_priority_fn=lambda: 0,
        )
    state = scan_index(
        config=config,
        settings=settings,
        adapter=adapter,
        control_path=control_path,
        parent_pid=parent_pid,
        job_id=job_id,
        priority_lowered=priority_lowered,
    )
    result_path.write_text(json.dumps({"state": state}), encoding="utf-8")


class FaceScannerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.source = self.root / "source"
        self.source.mkdir()
        self.index_dir = self.root / "index"
        self.index_dir.mkdir()
        self.index_path = self.index_dir / "index.sqlite"
        self._create_index()
        self.config = FacesConfig(
            self.root / "faces",
            self.root / "faces" / "models",
            b"f" * 32,
            min_face_size=32,
            min_sharpness=0,
            detector_floor_score=0.1,
            same_person_min_similarity=0.5,
        )
        initialize(self.config)
        self.control = self.root / "scan-control.json"
        self._write_control(stop=False, pause=False)
        self.adapter = FakeAdapter((_FACE,), (1.0, 0.0))
        self._add_person_reference()
        self.settings = EngineSettings(
            executable=self.root / "not-used",
            index_dir=self.index_dir,
            model_dir=self.root / "not-used-models",
            roots=(self.source,),
        )

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _create_index(self) -> None:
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
                    state TEXT NOT NULL,
                    detail TEXT,
                    info TEXT,
                    indexed_at REAL
                );
                PRAGMA user_version=5;
                """
            )

    def _write_control(self, *, stop: bool, pause: bool) -> None:
        self.control.write_text(
            json.dumps({"stop": stop, "pause": pause}), encoding="utf-8"
        )

    def _add_person_reference(self) -> None:
        crypto = FaceCrypto(self.config.encryption_key)
        with connect(self.config) as connection:
            connection.execute(
                "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                "VALUES('person-1','Synthetic Person','synthetic person','active','consented','now')"
            )
            connection.execute(
                "INSERT INTO enrollment_images(id,person_id,relative_path,sha256,embedding,model_id,"
                "accepted,created_at) VALUES(?,?,?,?,?,?,1,'now')",
                (
                    "reference-1", "person-1", "profile.png", "synthetic",
                    crypto.encrypt(struct.pack("<2f", 1.0, 0.0),
                                   associated_data=b"embedding:reference-1"),
                    self.adapter.model_id,
                ),
            )

    def _add_indexed_image(self, name: str = "photo.png") -> Path:
        path = self.source / name
        pixels = np.random.default_rng(42).integers(0, 256, (160, 160, 3), dtype=np.uint8)
        Image.fromarray(pixels, "RGB").save(path, format="PNG")
        metadata = path.stat()
        with closing(sqlite3.connect(self.index_path)) as connection, connection:
            connection.execute(
                "INSERT INTO files(path,kind,size,mtime,inode,device,state) "
                "VALUES(?,?,?,?,?,?,'done')",
                (
                    str(path), "image", metadata.st_size, metadata.st_mtime,
                    metadata.st_ino, metadata.st_dev,
                ),
            )
        return path

    def _scan(
        self,
        *,
        pause_requested=None,
        person_id: str | None = None,
        rescan_all: bool = False,
    ) -> dict:
        return scan_index(
            config=self.config,
            settings=self.settings,
            adapter=self.adapter,
            control_path=self.control,
            parent_pid=os.getppid(),
            person_id=person_id,
            rescan_all=rescan_all,
            pause_requested=pause_requested,
        )

    def test_new_and_unchanged_files_are_scanned_once_and_index_is_read_only(self) -> None:
        self._add_indexed_image()
        before = hashlib.sha256(self.index_path.read_bytes()).hexdigest()

        first = self._scan()
        second = self._scan()

        with connect(self.config) as connection:
            media_count = connection.execute("SELECT COUNT(*) FROM media_files").fetchone()[0]
            detection_count = connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0]
            review = connection.execute(
                "SELECT status FROM review WHERE detection_id=(SELECT id FROM detections LIMIT 1)"
            ).fetchone()
            quality = json.loads(connection.execute(
                "SELECT quality FROM detections LIMIT 1"
            ).fetchone()["quality"])
        after = hashlib.sha256(self.index_path.read_bytes()).hexdigest()
        self.assertEqual(first["state"], "completed")
        self.assertEqual((first["done"], first["detections"]), (1, 1))
        self.assertEqual((second["done"], second["total"]), (0, 0))
        self.assertEqual(media_count, 1)
        self.assertEqual(detection_count, 1)
        self.assertEqual(review["status"], "open")
        self.assertIn("lighting_mean", quality)
        self.assertIn("pose_estimate", quality)
        self.assertEqual(after, before)

    def test_auto_accept_requires_minimum_calibration_labels_and_skips_review_queue(self) -> None:
        self._add_indexed_image()
        pipeline_version = f"faces-v1:{self.adapter.model_id}"
        calibration = {
            "valid": True,
            "model_id": self.adapter.model_id,
            "pipeline_version": pipeline_version,
            "validation_count": 1,
            "positives": 1,
            "negatives": 0,
            "auto_accept_enabled": True,
            "thresholds": {
                "global": {"review": 0.5, "auto_accept": 0.9},
                "by_person": {"person-1": {"review": 0.5, "auto_accept": 0.9}},
            },
        }
        with connect(self.config) as connection:
            connection.execute(
                "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('face_calibration',?,'now')",
                (json.dumps(calibration),),
            )
        self._scan()
        with connect(self.config) as connection:
            status = connection.execute("SELECT status FROM detections").fetchone()["status"]
        self.assertEqual(status, "review")

        calibration.update({"validation_count": 20, "positives": 10, "negatives": 10})
        with connect(self.config) as connection:
            connection.execute(
                "UPDATE pipeline_meta SET value=? WHERE key='face_calibration'",
                (json.dumps(calibration),),
            )
        self._scan(rescan_all=True)
        with connect(self.config) as connection:
            statuses = connection.execute("SELECT status FROM detections").fetchall()
            review_count = connection.execute("SELECT COUNT(*) FROM review").fetchone()[0]
        self.assertEqual([row["status"] for row in statuses], ["auto"])
        self.assertEqual(review_count, 0)

    def test_changed_and_moved_files_get_new_media_keys_without_pruning_old_records(self) -> None:
        path = self._add_indexed_image()
        self._scan()

        pixels = np.random.default_rng(99).integers(0, 256, (160, 160, 3), dtype=np.uint8)
        Image.fromarray(pixels, "RGB").save(path, format="PNG")
        os.utime(path, ns=(path.stat().st_atime_ns, path.stat().st_mtime_ns + 2_000_000))
        metadata = path.stat()
        with closing(sqlite3.connect(self.index_path)) as connection, connection:
            connection.execute(
                "UPDATE files SET size=?,mtime=?,inode=?,device=? WHERE path=?",
                (metadata.st_size, metadata.st_mtime, metadata.st_ino, metadata.st_dev, str(path)),
            )
        self._scan()

        moved = self.source / "renamed.png"
        path.rename(moved)
        moved_metadata = moved.stat()
        with closing(sqlite3.connect(self.index_path)) as connection, connection:
            connection.execute(
                "UPDATE files SET path=?,size=?,mtime=?,inode=?,device=? WHERE path=?",
                (str(moved), moved_metadata.st_size, moved_metadata.st_mtime,
                 moved_metadata.st_ino, moved_metadata.st_dev, str(path)),
            )
        self._scan()

        with connect(self.config) as connection:
            media_rows = connection.execute(
                "SELECT relative_path,size,mtime_ns FROM media_files ORDER BY rowid"
            ).fetchall()
            detections = connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0]
        self.assertEqual(len(media_rows), 3)
        self.assertEqual(detections, 3)
        self.assertEqual(media_rows[-1]["relative_path"], "renamed.png")

    def test_unavailable_source_or_wrong_index_version_pauses_without_pruning(self) -> None:
        self._add_indexed_image()
        self._scan()
        with connect(self.config) as connection:
            before = (
                connection.execute("SELECT COUNT(*) FROM media_files").fetchone()[0],
                connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0],
            )

        self.source.rename(self.root / "source-offline")
        unavailable = self._scan()
        self.assertEqual(unavailable["state"], "paused")
        self.assertIn("unavailable", unavailable["message"])
        (self.root / "source-offline").rename(self.source)
        with closing(sqlite3.connect(self.index_path)) as connection, connection:
            connection.execute("PRAGMA user_version=4")
        unsupported = self._scan()

        with connect(self.config) as connection:
            after = (
                connection.execute("SELECT COUNT(*) FROM media_files").fetchone()[0],
                connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0],
            )
        self.assertEqual(unsupported["state"], "paused")
        self.assertEqual(after, before)

    def test_unmatched_faces_are_discarded_and_resume_skips_completed_files(self) -> None:
        self._add_indexed_image()
        self.adapter = FakeAdapter((_FACE,), (0.0, 1.0))
        first = self._scan()
        resumed = self._scan()
        with connect(self.config) as connection:
            detections = connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0]
        self.assertEqual(first["state"], "completed")
        self.assertEqual(first["detections"], 0)
        self.assertEqual(resumed["done"], 0)
        self.assertEqual(detections, 0)

    def test_person_rescan_compares_against_other_enrolled_people(self) -> None:
        self._add_indexed_image()
        crypto = FaceCrypto(self.config.encryption_key)
        with connect(self.config) as connection:
            connection.execute(
                "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                "VALUES('person-2','Other Person','other person','active','consented','now')"
            )
            connection.execute(
                "INSERT INTO enrollment_images(id,person_id,relative_path,sha256,embedding,model_id,"
                "accepted,created_at) VALUES(?,?,?,?,?,?,1,'now')",
                (
                    "reference-2", "person-2", "profile.png", "synthetic",
                    crypto.encrypt(struct.pack("<2f", 0.0, 1.0),
                                   associated_data=b"embedding:reference-2"),
                    self.adapter.model_id,
                ),
            )
        self.adapter = FakeAdapter((_FACE,), (0.0, 1.0))

        result = self._scan(person_id="person-1")

        with connect(self.config) as connection:
            detections = connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0]
        self.assertEqual(result["state"], "completed")
        self.assertEqual(result["detections"], 0)
        self.assertEqual(detections, 0)

    def test_stop_request_leaves_work_resumable(self) -> None:
        self._add_indexed_image()
        self._write_control(stop=True, pause=False)
        stopped = self._scan()
        with connect(self.config) as connection:
            pending_rows = connection.execute("SELECT COUNT(*) FROM media_files").fetchone()[0]
        self.assertEqual(stopped["state"], "stopped")
        self.assertEqual(pending_rows, 0)

        self._write_control(stop=False, pause=False)
        resumed = self._scan()
        self.assertEqual(resumed["state"], "completed")
        self.assertEqual(resumed["done"], 1)

    def test_database_claim_serializes_independent_worker_starts(self) -> None:
        _claim_scan(self.config, {
            "state": "queued", "job_id": "job-1", "done": 0, "total": 0,
        })
        with self.assertRaises(ScanAlreadyClaimed):
            _claim_scan(self.config, {
                "state": "queued", "job_id": "job-2", "done": 0, "total": 0,
            })

    def test_isolated_worker_scans_synthetic_media_with_injected_priority(self) -> None:
        self._add_indexed_image()
        job_id = "isolated-worker-job"
        _claim_scan(self.config, {
            "state": "queued", "job_id": job_id, "parent_pid": os.getpid(),
            "worker_pid": None, "done": 0, "total": 0,
        })
        result_path = self.root / "worker-result.json"
        context = multiprocessing.get_context("spawn")
        process = context.Process(
            target=_run_isolated_scan,
            args=(
                self.config, self.settings, self.adapter, self.control,
                os.getpid(), job_id, result_path,
            ),
        )
        process.start()
        process.join(timeout=30)
        if process.is_alive():
            process.terminate()
            process.join(timeout=5)
            self.fail("Synthetic face worker did not stop within the test timeout")
        self.assertEqual(process.exitcode, 0)
        report = json.loads(result_path.read_text(encoding="utf-8"))
        self.assertEqual(report["state"]["state"], "completed")
        self.assertTrue(report["state"]["priority_lowered"])

    def test_priority_failure_is_best_effort_and_keeps_thread_limits(self) -> None:
        def denied_nice(increment: int) -> int:
            raise PermissionError("restricted")

        with patch("cv2.setNumThreads") as set_num_threads:
            with self.assertLogs("app.faces.scanner", level="WARNING") as logs:
                lowered = set_worker_priority(
                    self.config,
                    nice_fn=denied_nice,
                    current_priority_fn=lambda: 0,
                )
        self.assertFalse(lowered)
        self.assertEqual(len(logs.records), 1)
        self.assertNotIn(str(self.root), logs.output[0])
        self.assertEqual(os.environ["OMP_NUM_THREADS"], str(self.config.max_threads))
        set_num_threads.assert_called_once_with(self.config.max_threads)

    @unittest.skipUnless(
        os.getenv("IIHS_RUN_REAL_PRIORITY_TEST") == "1",
        "set IIHS_RUN_REAL_PRIORITY_TEST=1 outside restricted sandboxes",
    )
    def test_real_worker_priority_skips_when_the_os_restricts_nice(self) -> None:
        self._add_indexed_image()
        job_id = "real-priority-worker-job"
        _claim_scan(self.config, {
            "state": "queued", "job_id": job_id, "parent_pid": os.getpid(),
            "worker_pid": None, "done": 0, "total": 0,
        })
        result_path = self.root / "real-priority-worker-result.json"
        process = multiprocessing.get_context("spawn").Process(
            target=_run_isolated_scan,
            args=(
                self.config, self.settings, self.adapter, self.control,
                os.getpid(), job_id, result_path, True,
            ),
        )
        process.start()
        process.join(timeout=30)
        if process.is_alive():
            process.terminate()
            process.join(timeout=5)
            self.fail("Synthetic face worker did not stop within the test timeout")
        self.assertEqual(process.exitcode, 0)
        report = json.loads(result_path.read_text(encoding="utf-8"))
        if not report["state"]["priority_lowered"]:
            self.skipTest("The operating system did not permit lowering worker priority")
        self.assertEqual(report["state"]["state"], "completed")

    def test_worker_waits_while_the_index_owner_is_busy(self) -> None:
        self._add_indexed_image()
        self._write_control(stop=False, pause=True)
        release_pause = threading.Thread(
            target=lambda: (time.sleep(0.1), self._write_control(stop=False, pause=False)),
            daemon=True,
        )
        release_pause.start()
        started = time.monotonic()
        result = self._scan(pause_requested=lambda: True)
        release_pause.join(timeout=1)
        self.assertEqual(result["state"], "completed")
        self.assertGreaterEqual(time.monotonic() - started, 0.4)

    @unittest.skipUnless(_FFMPEG, "ffmpeg is required for video sampling")
    def test_video_sampler_extracts_bounded_interval_frames_from_synthetic_media(self) -> None:
        assert _FFMPEG is not None
        path = self.root / "synthetic.avi"
        subprocess.run(
            [
                _FFMPEG, "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=size=160x120:rate=1:duration=11",
                "-c:v", "mjpeg", "-q:v", "3", str(path),
            ],
            check=True,
            timeout=30,
        )
        frames = list(_video_frames(path, threads=1))
        self.assertEqual([frame_ms for frame_ms, _ in frames], [0, 5000, 10000])
        self.assertTrue(all(data.startswith(b"\xff\xd8") for _, data in frames))

    def test_pending_index_rows_do_not_trigger_scans_or_remove_records(self) -> None:
        path = self._add_indexed_image()
        self._scan()
        with closing(sqlite3.connect(self.index_path)) as connection, connection:
            connection.execute(
                "UPDATE files SET state='pending' WHERE path=?", (str(path),)
            )
        result = self._scan()
        with connect(self.config) as connection:
            media_count = connection.execute("SELECT COUNT(*) FROM media_files").fetchone()[0]
            detection_count = connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0]
        self.assertEqual(result["done"], 0)
        self.assertEqual(media_count, 1)
        self.assertEqual(detection_count, 1)

    def test_incomplete_index_scan_pauses_before_face_records_change(self) -> None:
        self._add_indexed_image()
        self._scan()
        with closing(sqlite3.connect(self.index_path)) as connection, connection:
            connection.execute("DROP TABLE files")
        result = self._scan()
        with connect(self.config) as connection:
            count = connection.execute("SELECT COUNT(*) FROM detections").fetchone()[0]
        self.assertEqual(result["state"], "paused")
        self.assertEqual(count, 1)


if __name__ == "__main__":
    unittest.main()
