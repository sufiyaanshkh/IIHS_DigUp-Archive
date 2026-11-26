from __future__ import annotations

import asyncio
import os
import stat
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto
from app.faces.db import connect
from app.faces.enrollment import EnrollmentError
from app.faces.service import FaceService, ScanUnavailable


class FaceGovernanceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.config = FacesConfig(
            self.root / "face-data",
            self.root / "face-data" / "models",
            b"g" * 32,
        )
        self.service = FaceService(self.config)
        self.service.initialize()
        self.crypto = FaceCrypto(self.config.encryption_key)

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _insert_person(self, person_id: str, *, status: str, former_at: str | None = None) -> None:
        with connect(self.config) as connection:
            connection.execute(
                "INSERT INTO people(id,display_name,normalized_name,status,consent_state,"
                "consent_at,notice_version,created_at,former_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    person_id,
                    f"Synthetic {person_id}",
                    person_id.casefold(),
                    status,
                    "consented",
                    "2025-01-01T00:00:00+00:00",
                    "synthetic-v1",
                    "2025-01-01T00:00:00+00:00",
                    former_at,
                ),
            )
            embedding = self.crypto.encrypt(
                b"synthetic embedding",
                associated_data=f"embedding:{person_id}".encode(),
            )
            crop = self.crypto.encrypt(
                b"synthetic crop",
                associated_data=f"crop:{person_id}".encode(),
            )
            connection.execute(
                "INSERT INTO enrollment_images(id,person_id,relative_path,sha256,embedding,crop,"
                "model_id,accepted,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    f"reference-{person_id}",
                    person_id,
                    "synthetic.png",
                    "0" * 64,
                    embedding,
                    crop,
                    "fake-model",
                    1,
                    "2025-01-01T00:00:00+00:00",
                ),
            )
            connection.execute(
                "INSERT INTO face_hard_negatives(id,person_id,detection_id,embedding,model_id,"
                "created_by,created_at) VALUES(?,?,?,?,?,?,?)",
                (
                    f"negative-{person_id}",
                    person_id,
                    f"source-detection-{person_id}",
                    embedding,
                    "fake-model",
                    "synthetic-admin",
                    "2025-01-01T00:00:00+00:00",
                ),
            )
            connection.execute(
                "INSERT INTO enrollment_sources(source_key,person_id,applied_by,source_root_id,"
                "relative_path,created_at) VALUES(?,?,?,?,?,?)",
                (
                    f"source-{person_id}",
                    person_id,
                    "synthetic-admin",
                    "synthetic-root",
                    person_id,
                    "2025-01-01T00:00:00+00:00",
                ),
            )

    def _insert_detection(
        self,
        detection_id: str,
        person_id: str,
        *,
        created_at: str,
        status: str = "review",
    ) -> None:
        media_id = f"media-{detection_id}"
        with connect(self.config) as connection:
            connection.execute(
                "INSERT INTO media_files(id,root_id,relative_path,size,mtime_ns,kind,pipeline_version,"
                "scanned_at,status) VALUES(?,?,?,?,?,'image','synthetic-v1',?,'done')",
                (
                    media_id,
                    "synthetic-root",
                    f"{detection_id}.png",
                    16,
                    1,
                    created_at,
                ),
            )
            connection.execute(
                "INSERT INTO detections(id,media_id,bbox,det_score,person_id,match_score,"
                "runner_up_score,status,model_id,created_at) VALUES(?,?,?, ?,?, ?,?, ?,?,?)",
                (
                    detection_id,
                    media_id,
                    "[0.1,0.1,0.5,0.5]",
                    0.9,
                    person_id,
                    0.7,
                    0.2,
                    status,
                    "fake-model",
                    created_at,
                ),
            )
            if status == "review":
                connection.execute(
                    "INSERT INTO review(id,detection_id,proposed_person_id,status,created_at,"
                    "updated_at) VALUES(?,?,?,'open',?,?)",
                    (
                        f"review-{detection_id}",
                        detection_id,
                        person_id,
                        created_at,
                        created_at,
                    ),
                )

    def test_opt_out_purges_all_person_biometrics_and_excludes_matching(self) -> None:
        self._insert_person("optout-person", status="active")
        self._insert_detection(
            "optout-detection",
            "optout-person",
            created_at="2025-01-01T00:00:00+00:00",
        )
        with connect(self.config) as connection:
            stored = connection.execute(
                "SELECT embedding,crop FROM enrollment_images WHERE person_id='optout-person'"
            ).fetchone()
            self.assertNotEqual(stored["embedding"], b"synthetic embedding")
            self.assertNotEqual(stored["crop"], b"synthetic crop")
            self.assertEqual(
                self.crypto.decrypt(
                    stored["embedding"],
                    associated_data=b"embedding:optout-person",
                ),
                b"synthetic embedding",
            )

        updated = self.service.update_person(
            person_id="optout-person",
            actor_user_id="synthetic-admin",
            request_id="synthetic-optout",
            changes={"consent_state": "opted_out"},
        )

        self.assertEqual(updated["status"], "opted_out")
        self.assertEqual(updated["consent_state"], "opted_out")
        self.assertEqual(self.service.list_search_people(), [])
        with connect(self.config) as connection:
            for table in ("enrollment_images", "face_hard_negatives", "enrollment_sources"):
                self.assertEqual(
                    connection.execute(
                        f"SELECT COUNT(*) FROM {table} WHERE person_id=?",
                        ("optout-person",),
                    ).fetchone()[0],
                    0,
                    table,
                )
            self.assertIsNone(connection.execute(
                "SELECT id FROM detections WHERE id='optout-detection'"
            ).fetchone())
            self.assertIsNone(connection.execute(
                "SELECT id FROM review WHERE detection_id='optout-detection'"
            ).fetchone())

    def test_lawful_basis_requires_date_notice_and_a_recorded_note(self) -> None:
        self._insert_person("basis-person", status="active")

        with self.assertRaisesRegex(EnrollmentError, "legal-basis note"):
            self.service.update_person(
                person_id="basis-person",
                actor_user_id="synthetic-admin",
                request_id="basis-missing",
                changes={
                    "consent_state": "lawful_basis",
                    "consent_at": "2025-02-01T00:00:00+00:00",
                    "notice_version": "synthetic-v2",
                },
            )

        updated = self.service.update_person(
            person_id="basis-person",
            actor_user_id="synthetic-admin",
            request_id="basis-recorded",
            changes={
                "consent_state": "lawful_basis",
                "consent_at": "2025-02-01T00:00:00+00:00",
                "notice_version": "synthetic-v2",
                "consent_basis_note": "Synthetic test basis",
            },
        )

        self.assertEqual(updated["consent_basis_note"], "Synthetic test basis")

    def test_retention_purges_expired_former_people_and_review_detections_with_audit(self) -> None:
        self._insert_person(
            "former-old",
            status="former",
            former_at="2000-01-01T00:00:00+00:00",
        )
        self._insert_person("active-review", status="active")
        self._insert_detection(
            "former-old-detection",
            "former-old",
            created_at="2000-01-01T00:00:00+00:00",
            status="confirmed",
        )
        self._insert_detection(
            "review-old",
            "active-review",
            created_at="2000-01-01T00:00:00+00:00",
        )
        recent = datetime.now(timezone.utc).isoformat()
        self._insert_detection(
            "review-recent",
            "active-review",
            created_at=recent,
        )
        self.service.set_retention_policy(
            former_employee_days=30,
            review_detection_days=30,
            actor_user_id="synthetic-admin",
            request_id="policy-update",
        )

        result = self.service.run_retention_purge(
            actor_user_id="synthetic-admin",
            request_id="synthetic-purge",
        )

        self.assertEqual(result["former_people_purged"], 1)
        self.assertEqual(result["review_detections_purged"], 1)
        self.assertNotIn("former-old", [person["id"] for person in self.service.list_people()])
        with connect(self.config) as connection:
            self.assertIsNone(connection.execute(
                "SELECT id FROM detections WHERE id='former-old-detection'"
            ).fetchone())
            self.assertIsNone(connection.execute(
                "SELECT id FROM detections WHERE id='review-old'"
            ).fetchone())
            self.assertIsNotNone(connection.execute(
                "SELECT id FROM detections WHERE id='review-recent'"
            ).fetchone())
        events, total = self.service.list_audit_events(limit=100, offset=0)
        actions = {event["action"] for event in events}
        self.assertGreaterEqual(total, 4)
        self.assertIn("face_retention.former_person_purged", actions)
        self.assertIn("face_retention.review_detection_purged", actions)
        self.assertIn("face_retention.purge_completed", actions)
        self.assertNotIn("details", events[0])

    def test_scheduled_retention_loop_runs_policy_before_waiting(self) -> None:
        self._insert_person(
            "scheduled-former",
            status="former",
            former_at="2000-01-01T00:00:00+00:00",
        )
        self.service.set_retention_policy(
            former_employee_days=30,
            review_detection_days=None,
            actor_user_id="synthetic-admin",
            request_id="scheduled-policy",
        )

        async def stop_after_first_run(_delay: float) -> None:
            raise asyncio.CancelledError

        with patch("app.faces.service.asyncio.sleep", stop_after_first_run):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(self.service._retention_loop())

        self.assertNotIn("scheduled-former", [person["id"] for person in self.service.list_people()])

    def test_kill_switch_waits_for_an_external_worker_to_stop(self) -> None:
        states = iter((
            {"state": "stopping", "worker_pid": 1234},
            {"state": "stopped", "worker_pid": 1234},
        ))

        async def run() -> None:
            with patch.object(self.service, "stop_scan", new=AsyncMock()), \
                    patch.object(self.service, "_scan_state", side_effect=lambda: next(states)), \
                    patch.object(self.service, "_pid_is_alive", side_effect=(True, False)), \
                    patch("app.faces.service.asyncio.sleep", new=AsyncMock()):
                await self.service._stop_scan_for_purge()

        asyncio.run(run())

    def test_kill_switch_aborts_purge_when_worker_stop_cannot_be_confirmed(self) -> None:
        self._insert_person("worker-active", status="active")

        async def run() -> None:
            with patch.object(self.service, "stop_scan", new=AsyncMock()), \
                    patch.object(
                        self.service,
                        "_scan_state",
                        return_value={"state": "scanning", "worker_pid": 1234},
                    ), \
                    patch.object(self.service, "_pid_is_alive", return_value=True), \
                    patch("app.faces.service.asyncio.sleep", new=AsyncMock()):
                with self.assertRaises(ScanUnavailable):
                    await self.service.kill_switch(
                        confirmation="PURGE ALL FACE DATA",
                        actor_user_id="synthetic-admin",
                        request_id="active-worker",
                    )

        asyncio.run(run())
        self.assertTrue(self.service.is_enabled())
        self.assertIn("worker-active", [person["id"] for person in self.service.list_people()])

    def test_kill_switch_requires_typed_confirmation_then_purges_and_disables(self) -> None:
        self._insert_person("kill-person", status="active")
        self._insert_detection(
            "kill-detection",
            "kill-person",
            created_at="2025-01-01T00:00:00+00:00",
        )
        with self.assertRaisesRegex(EnrollmentError, "confirmation"):
            asyncio.run(self.service.kill_switch(
                confirmation="wrong",
                actor_user_id="synthetic-admin",
                request_id="bad-kill",
            ))
        self.assertTrue(self.service.is_enabled())

        result = asyncio.run(self.service.kill_switch(
            confirmation="PURGE ALL FACE DATA",
            actor_user_id="synthetic-admin",
            request_id="synthetic-kill",
        ))

        self.assertFalse(result["enabled"])
        self.assertFalse(self.service.is_enabled())
        self.assertEqual(self.service.status()["counts"]["people"], 0)
        if os.name == "posix":
            self.assertEqual(
                stat.S_IMODE((self.config.data_dir / "faces.sqlite").stat().st_mode),
                0o600,
            )
        with connect(self.config) as connection:
            for table in (
                "people", "enrollment_images", "media_files", "detections", "review",
                "face_hard_negatives", "enrollment_sources",
            ):
                self.assertEqual(connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)
            self.assertEqual(
                connection.execute(
                    "SELECT value FROM pipeline_meta WHERE key='face_kill_switch'"
                ).fetchone()["value"],
                "true",
            )
        events, _ = self.service.list_audit_events(limit=100, offset=0)
        self.assertIn("face_kill_switch.activated", {event["action"] for event in events})
        with self.assertRaises(ScanUnavailable):
            asyncio.run(self.service.start_scan())
        restarted_service = FaceService(self.config)
        restarted_service.initialize()
        self.assertFalse(restarted_service.is_enabled())


if __name__ == "__main__":
    unittest.main()
