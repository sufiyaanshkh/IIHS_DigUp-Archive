from __future__ import annotations

import json
import struct
import tempfile
import unittest
from pathlib import Path

from app.faces.calibration import (
    CalibrationInsufficientData,
    choose_threshold,
    classification_metrics,
)
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto
from app.faces.db import connect, initialize
from app.faces.scanner import _match_person
from app.faces.service import CalibrationConflict, FaceService


class FaceCalibrationMathTests(unittest.TestCase):
    def test_selects_threshold_with_requested_false_match_rate(self) -> None:
        samples = [(0.8 + index / 100, True) for index in range(10)]
        samples += [(0.1 + index / 100, False) for index in range(10)]
        threshold = choose_threshold(samples, 0)
        self.assertEqual(threshold, 0.8)
        metrics = classification_metrics(samples, threshold)
        self.assertEqual(metrics["precision"], 1.0)
        self.assertEqual(metrics["recall"], 1.0)
        self.assertEqual(metrics["false_match_rate"], 0.0)

    def test_rejects_a_validation_set_below_the_minimum(self) -> None:
        with self.assertRaises(CalibrationInsufficientData):
            choose_threshold([(0.9, True), (0.1, False)], 0.01)


class FaceReviewServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.config = FacesConfig(self.root / "faces", self.root / "models", b"k" * 32)
        initialize(self.config)
        self.service = FaceService(self.config)
        self.service.model_id = "synthetic-model"
        self.crypto = FaceCrypto(self.config.encryption_key)
        with connect(self.config) as connection:
            for person_id, name in (("person-1", "Synthetic One"), ("person-2", "Synthetic Two")):
                connection.execute(
                    "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                    "VALUES(?,?,?,'active','consented','now')",
                    (person_id, name, name.casefold()),
                )
            self._insert_reference(connection, "reference-1", "person-1", (1.0, 0.0))

    def _insert_reference(self, connection, image_id: str, person_id: str, vector) -> None:
        raw = struct.pack(f"<{len(vector)}f", *vector)
        encrypted = self.crypto.encrypt(raw, associated_data=f"embedding:{image_id}".encode())
        connection.execute(
            "INSERT INTO enrollment_images"
            "(id,person_id,relative_path,sha256,quality,embedding,model_id,accepted,created_at) "
            "VALUES(?,?,?,?,?,?, 'synthetic-model',1,'now')",
            (
                image_id,
                person_id,
                f"{image_id}.jpg",
                image_id,
                json.dumps({"pose_estimate": "frontal", "lighting_mean": 0.5, "lighting_std": 0.2}),
                encrypted,
            ),
        )

    def _insert_review(
        self,
        detection_id: str,
        *,
        vector=(0.0, 1.0),
        status="review",
        proposed_person_id="person-1",
        score=0.8,
        model_id="synthetic-model",
        pipeline_version="faces-v1:synthetic-model",
        quality=None,
    ) -> None:
        quality_data = quality or {
            "pose_estimate": "profile",
            "lighting_mean": 0.8,
            "lighting_std": 0.35,
        }
        encrypted = self.crypto.encrypt(
            struct.pack(f"<{len(vector)}f", *vector),
            associated_data=f"detection:{detection_id}".encode(),
        )
        with connect(self.config) as connection:
            connection.execute(
                "INSERT INTO media_files"
                "(id,root_id,relative_path,size,mtime_ns,kind,pipeline_version,status) "
                "VALUES(?,?,?,1,1,'image',?,'done')",
                (f"media-{detection_id}", "root", f"{detection_id}.jpg", pipeline_version),
            )
            connection.execute(
                "INSERT INTO detections"
                "(id,media_id,bbox,det_score,quality,person_id,match_score,runner_up_score,status,"
                "model_id,embedding,created_at) VALUES(?,?,'[0.1,0.2,0.3,0.4]',0.99,?,?,?,"
                "0.2,?,?,?,'now')",
                (
                    detection_id,
                    f"media-{detection_id}",
                    json.dumps(quality_data),
                    proposed_person_id,
                    score,
                    status,
                    model_id,
                    encrypted,
                ),
            )
            if status == "review":
                connection.execute(
                    "INSERT INTO review(id,detection_id,proposed_person_id,status,created_at,updated_at) "
                    "VALUES(?,?,?,'open','now','now')",
                    (detection_id, detection_id, proposed_person_id),
                )

    def test_human_confirmation_adds_only_diverse_encrypted_reference(self) -> None:
        self._insert_review("confirmed-1")
        result = self.service.review_detection(
            detection_id="confirmed-1",
            action="confirm",
            person_id=None,
            reason="Synthetic reviewer confirmation",
            actor_user_id="reviewer-1",
            request_id="request-1",
        )
        self.assertTrue(result["reference_added"])
        self.assertEqual(result["reference_reason"], "added")
        with connect(self.config) as connection:
            detection = connection.execute(
                "SELECT status,reviewed_by FROM detections WHERE id='confirmed-1'"
            ).fetchone()
            review = connection.execute(
                "SELECT status,reason,reviewed_by,reviewed_at FROM review WHERE detection_id='confirmed-1'"
            ).fetchone()
            reference = connection.execute(
                "SELECT id,embedding,source_detection_id FROM enrollment_images "
                "WHERE source_detection_id='confirmed-1'"
            ).fetchone()
        self.assertEqual((detection["status"], detection["reviewed_by"]), ("confirmed", "reviewer-1"))
        self.assertEqual((review["status"], review["reason"], review["reviewed_by"]),
                         ("confirmed", "Synthetic reviewer confirmation", "reviewer-1"))
        self.assertIsNotNone(review["reviewed_at"])
        self.assertEqual(
            self.crypto.decrypt(
                reference["embedding"],
                associated_data=f"embedding:{reference['id']}".encode(),
            ),
            struct.pack("<2f", 0.0, 1.0),
        )

    def test_reference_expansion_respects_cap(self) -> None:
        with connect(self.config) as connection:
            for index in range(2, 16):
                self._insert_reference(connection, f"reference-{index}", "person-1", (0.0, 1.0))
        self._insert_review("at-cap")
        result = self.service.review_detection(
            detection_id="at-cap",
            action="confirm",
            person_id=None,
            reason="At reference cap",
            actor_user_id="reviewer-1",
            request_id=None,
        )
        self.assertFalse(result["reference_added"])
        self.assertEqual(result["reference_reason"], "reference_cap_reached")

    def test_reference_expansion_requires_pose_or_lighting_diversity(self) -> None:
        self._insert_review(
            "not-diverse",
            quality={"pose_estimate": "frontal", "lighting_mean": 0.53, "lighting_std": 0.21},
        )
        result = self.service.review_detection(
            detection_id="not-diverse",
            action="confirm",
            person_id=None,
            reason="Synthetic same-pose review",
            actor_user_id="reviewer-1",
            request_id=None,
        )
        self.assertFalse(result["reference_added"])
        self.assertEqual(result["reference_reason"], "not_pose_or_lighting_diverse")

    def test_rejection_stores_encrypted_negative_that_raises_match_floor(self) -> None:
        self._insert_review("rejected-1", vector=(1.0, 0.0))
        result = self.service.review_detection(
            detection_id="rejected-1",
            action="reject",
            person_id=None,
            reason="Synthetic non-match",
            actor_user_id="reviewer-1",
            request_id=None,
        )
        self.assertTrue(result["hard_negative_stored"])
        with connect(self.config) as connection:
            negative = connection.execute(
                "SELECT id,embedding FROM face_hard_negatives WHERE detection_id='rejected-1'"
            ).fetchone()
        raw = self.crypto.decrypt(
            negative["embedding"],
            associated_data=f"hard-negative:{negative['id']}".encode(),
        )
        self.assertEqual(raw, struct.pack("<2f", 1.0, 0.0))
        matched, _, _ = _match_person(
            (1.0, 0.0),
            [("person-1", (1.0, 0.0))],
            negatives=[("person-1", (1.0, 0.0))],
        )
        self.assertIsNone(matched)

    def test_hard_negative_store_keeps_the_per_person_cap(self) -> None:
        with connect(self.config) as connection:
            for index in range(100):
                negative_id = f"old-negative-{index:03d}"
                encrypted = self.crypto.encrypt(
                    struct.pack("<2f", 0.0, 1.0),
                    associated_data=f"hard-negative:{negative_id}".encode(),
                )
                connection.execute(
                    "INSERT INTO face_hard_negatives"
                    "(id,person_id,detection_id,embedding,model_id,created_by,created_at) "
                    "VALUES(?,?,?,?,'synthetic-model','reviewer-1',?)",
                    (
                        negative_id,
                        "person-1",
                        f"old-detection-{index}",
                        encrypted,
                        f"2000-01-{index + 1:02d}",
                    ),
                )
        self._insert_review("new-negative", vector=(0.0, 1.0))
        result = self.service.review_detection(
            detection_id="new-negative",
            action="reject",
            person_id=None,
            reason="Synthetic cap review",
            actor_user_id="reviewer-1",
            request_id=None,
        )
        self.assertTrue(result["hard_negative_stored"])
        with connect(self.config) as connection:
            count = connection.execute(
                "SELECT COUNT(*) FROM face_hard_negatives WHERE person_id='person-1'"
            ).fetchone()[0]
            new_row = connection.execute(
                "SELECT 1 FROM face_hard_negatives WHERE detection_id='new-negative'"
            ).fetchone()
        self.assertEqual(count, 100)
        self.assertIsNotNone(new_row)

    def test_someone_else_assigns_correct_person_and_negates_proposed_person(self) -> None:
        self._insert_review("someone-else")
        result = self.service.review_detection(
            detection_id="someone-else",
            action="someone_else",
            person_id="person-2",
            reason="Synthetic identity correction",
            actor_user_id="reviewer-1",
            request_id=None,
        )
        self.assertTrue(result["hard_negative_stored"])
        with connect(self.config) as connection:
            detection = connection.execute(
                "SELECT person_id,status FROM detections WHERE id='someone-else'"
            ).fetchone()
            review = connection.execute(
                "SELECT status FROM review WHERE detection_id='someone-else'"
            ).fetchone()
            negative = connection.execute(
                "SELECT person_id FROM face_hard_negatives WHERE detection_id='someone-else'"
            ).fetchone()
        self.assertEqual((detection["person_id"], detection["status"]), ("person-2", "confirmed"))
        self.assertEqual(review["status"], "someone_else")
        self.assertEqual(negative["person_id"], "person-1")

    def test_auto_detections_cannot_enter_review_learning_loop(self) -> None:
        self._insert_review("auto-1", status="auto")
        with self.assertRaises(KeyError):
            self.service.review_detection(
                detection_id="auto-1",
                action="confirm",
                person_id=None,
                reason="Should not be learnable",
                actor_user_id="reviewer-1",
                request_id=None,
            )

    def test_calibration_metrics_are_stored_and_auto_accept_requires_valid_set(self) -> None:
        for index in range(10):
            self._insert_review(
                f"positive-{index}",
                status="confirmed",
                score=0.8 + index / 100,
            )
            self._insert_review(
                f"negative-{index}",
                status="rejected",
                score=0.1 + index / 100,
            )
            with connect(self.config) as connection:
                for detection_id, label in (
                    (f"positive-{index}", "confirmed"),
                    (f"negative-{index}", "rejected"),
                ):
                    connection.execute(
                        "INSERT INTO review"
                        "(id,detection_id,proposed_person_id,status,reason,reviewed_by,reviewed_at,"
                        "created_at,updated_at) VALUES(?,?,?,?,'synthetic label','reviewer-1','now','now','now')",
                        (f"review-{detection_id}", detection_id, "person-1", label),
                    )

        calibration = self.service.run_calibration(
            target_false_match_rate=0,
            actor_user_id="admin-1",
            request_id=None,
        )
        self.assertEqual(calibration["validation_count"], 20)
        self.assertEqual(calibration["metrics"]["overall"]["precision"], 1.0)
        self.assertEqual(calibration["metrics"]["overall"]["recall"], 1.0)
        self.assertEqual(calibration["metrics"]["by_group"][0]["group"], "image")
        self.assertFalse(calibration["auto_accept_enabled"])
        status = self.service.set_auto_accept(
            enabled=True,
            actor_user_id="admin-1",
            request_id=None,
        )
        self.assertTrue(status["can_enable_auto_accept"])
        self.assertTrue(status["calibration"]["auto_accept_enabled"])

    def test_stale_calibration_cannot_enable_auto_accept(self) -> None:
        with connect(self.config) as connection:
            connection.execute(
                "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('face_calibration',?, 'now')",
                (json.dumps({
                    "valid": True,
                    "model_id": self.service.model_id,
                    "pipeline_version": "faces-v0:synthetic-model",
                    "validation_count": 20,
                    "positives": 10,
                    "negatives": 10,
                    "auto_accept_enabled": False,
                }),),
            )
        with self.assertRaises(CalibrationConflict):
            self.service.set_auto_accept(
                enabled=True,
                actor_user_id="admin-1",
                request_id=None,
            )


if __name__ == "__main__":
    unittest.main()
