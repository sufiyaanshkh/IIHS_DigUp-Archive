from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import math
import os
import sqlite3
import struct
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath
from threading import Event

from app.faces.adapter import FaceModelUnavailable
from app.faces.calibration import (
    CalibrationInsufficientData,
    MIN_CLASS_LABELS,
    MIN_CALIBRATION_LABELS,
    choose_threshold,
    classification_metrics,
)
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto, FaceCryptoError
from app.faces.db import audit, connect, initialize, status_counts
from app.faces.enrollment import (
    EnrollmentError,
    PreparedEnrollment,
    flag_existing_similarities,
    normalize_name,
    prepare_enrollment,
)
from app.faces.models import load_manifest, model_paths
from app.faces.scanner import (
    _PIPELINE_VERSION,
    ScanAlreadyClaimed,
    _cosine,
    _claim_scan,
    _read_control,
    _scan_state,
    _write_scan_state,
)
from app.settings.browser import DirectoryUnavailable


log = logging.getLogger(__name__)


class EnrollmentConflict(RuntimeError):
    def __init__(self, detail: str, *, directory_ref: str | None = None, action: str | None = None):
        super().__init__(detail)
        self.directory_ref = directory_ref
        self.action = action


class EnrollmentUnavailable(RuntimeError):
    pass


class ScanConflict(RuntimeError):
    pass


class ScanUnavailable(RuntimeError):
    pass


class ReviewConflict(RuntimeError):
    pass


class CalibrationConflict(RuntimeError):
    pass


@dataclass
class _EnrollmentJob:
    id: str
    actor_user_id: str
    root_path: Path
    root_identity: str
    relative_path: str
    state: str = "queued"
    done: int = 0
    total: int = 0
    error: str | None = None
    prepared: PreparedEnrollment | None = None
    apply_result: dict | None = None
    created_at: float = field(default_factory=time.monotonic)
    task: asyncio.Task | None = None
    cancel_event: Event = field(default_factory=Event)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


class FaceService:
    def __init__(
        self,
        config: FacesConfig,
        *,
        settings_service=None,
        adapter=None,
        index_job=None,
    ):
        self.config = config
        self.settings_service = settings_service
        self._adapter = adapter
        self.index_job = index_job
        self._adapter_lock = asyncio.Lock()
        self._job_lock = asyncio.Lock()
        self._jobs: dict[str, _EnrollmentJob] = {}
        self._scan_process: subprocess.Popen | None = None
        self._scan_monitor_task: asyncio.Task | None = None
        self._resume_task: asyncio.Task | None = None
        self._retention_task: asyncio.Task | None = None
        self._retention_paused = False
        self._retention_error: str | None = None
        self._kill_switching = False
        self._kill_switch_complete = False
        self._scan_stop_requested = False
        self._scan_control_path = config.data_dir / "scan-control.json"
        self.worker_state = "idle"
        self.model_id = load_manifest(profile=config.model_profile)["model_id"]
        self.database_path = None

    def initialize(self) -> None:
        self.database_path = initialize(self.config)
        self.worker_state = _scan_state(self.config).get("state", "idle")

    def start_resume_in_background(self) -> None:
        if self.is_enabled() and (self._resume_task is None or self._resume_task.done()):
            self._resume_task = asyncio.create_task(self._resume_in_background())
            self._resume_task.add_done_callback(self._log_resume_failure)

    def start_retention_purge_in_background(self) -> None:
        if self.is_enabled() and (self._retention_task is None or self._retention_task.done()):
            self._retention_task = asyncio.create_task(self._retention_loop())

    async def _retention_loop(self) -> None:
        while True:
            try:
                if not self._retention_paused and self.is_enabled():
                    await asyncio.to_thread(
                        self.run_retention_purge,
                        actor_user_id="system:face-retention",
                        request_id=None,
                    )
                    self._retention_error = None
            except (OSError, sqlite3.Error, ValueError):
                self._retention_error = "Scheduled retention purge failed"
                log.error("Scheduled face retention purge failed")
            await asyncio.sleep(24 * 60 * 60)

    async def _resume_in_background(self) -> None:
        await self.resume_interrupted_enrollment()
        await self.resume_interrupted_scan()

    def _save_pending_enrollment(
        self,
        *,
        root_id: str,
        relative_path: str,
        actor_user_id: str,
        root_path: Path | None = None,
    ) -> None:
        payload = json.dumps(
            {
                "root_id": root_id,
                "relative_path": relative_path,
                "actor_user_id": actor_user_id,
                "root_path": str(root_path) if root_path is not None else "",
            },
            separators=(",", ":"),
        )
        with connect(self.config) as connection:
            connection.execute(
                "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('pending_enrollment',?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                (payload, _utc_now()),
            )
            if root_path is not None:
                connection.execute(
                    "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('watched_enrollment_root',?,?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    (str(root_path), _utc_now()),
                )
            connection.commit()

    def get_watched_enrollment_root(self) -> Path | None:
        if not self.is_enabled() or self.database_path is None:
            return None
        try:
            with connect(self.config) as connection:
                row = connection.execute(
                    "SELECT value FROM pipeline_meta WHERE key='watched_enrollment_root'"
                ).fetchone()
            if row is None or not str(row["value"]).strip():
                return None
            return Path(str(row["value"]).strip())
        except (OSError, sqlite3.Error):
            return None

    async def auto_enroll_watched_changes(self) -> None:
        """Re-preview and auto-enroll non-conflicting people when watched enrollment folder changes."""
        root_path = self.get_watched_enrollment_root()
        if root_path is None or not root_path.is_dir() or not self.is_enabled():
            return
        if any(j.state in {"queued", "running"} for j in self._jobs.values()):
            return
        try:
            adapter = await self._load_adapter()
            prepared = await asyncio.to_thread(
                prepare_enrollment,
                root_path,
                root_identity=self._directory_identity(root_path),
                config=self.config,
                adapter=adapter,
            )
            with connect(self.config) as connection:
                existing_by_name = {
                    row["normalized_name"]: row["id"]
                    for row in connection.execute(
                        "SELECT id, normalized_name FROM people WHERE status != 'opted_out'"
                    ).fetchall()
                }
            direct_edits = []
            for person in prepared.people:
                if person["skipped"] or person["usable_photos"] <= 0:
                    continue
                if "name_collision_requires_employee_id" in person.get("issues", []):
                    continue
                norm = normalize_name(person["display_name"]).casefold()
                edit = {
                    "folder": person["folder"],
                    "skip": False,
                    "status": "active",
                    "employee_id": person["employee_id"],
                    "email": person["email"],
                    "consent_state": "lawful_basis",
                    "consent_at": _utc_now(),
                    "notice_version": "internal-directory",
                    "consent_basis_note": "IIHS employee directory",
                    "exclude_photos": [],
                }
                if norm in existing_by_name:
                    edit["merge_into"] = existing_by_name[norm]
                direct_edits.append(edit)
            if not direct_edits:
                return
            job_id = uuid.uuid4().hex
            job = _EnrollmentJob(
                id=job_id,
                actor_user_id="system-watcher",
                root_id="watched",
                relative_path=root_path.name,
                root_path=root_path,
                root_identity=prepared.root_identity,
                state="ready",
                prepared=prepared,
            )
            async with self._job_lock:
                self._jobs[job_id] = job
            applied = await asyncio.to_thread(
                self.apply_enrollment,
                job_id=job_id,
                actor_user_id="system-watcher",
                request_id=None,
                edits=direct_edits,
            )
            if applied.get("photos_stored", 0) > 0:
                await self.start_scan(rescan_all=False)
        except Exception:
            log.debug("Watched enrollment auto-sync skipped", exc_info=True)

    def _clear_pending_enrollment(self) -> None:
        with connect(self.config) as connection:
            connection.execute("DELETE FROM pipeline_meta WHERE key='pending_enrollment'")
            connection.commit()

    async def resume_interrupted_enrollment(self) -> None:
        if not self.is_enabled() or self.database_path is None:
            return
        try:
            with connect(self.config) as connection:
                row = connection.execute(
                    "SELECT value FROM pipeline_meta WHERE key='pending_enrollment'"
                ).fetchone()
            if row is None:
                return
            saved = json.loads(row["value"])
            raw_root_path = str(saved.get("root_path", "")).strip()
            relative_path = str(saved.get("relative_path", ""))
            actor_user_id = str(saved.get("actor_user_id", "system:enrollment-resume"))
            if not raw_root_path:
                self._clear_pending_enrollment()
                return
            root_path = Path(raw_root_path).resolve()
            if not root_path.is_dir():
                return
            root_identity = hashlib.sha256(
                os.path.normcase(str(root_path)).encode("utf-8")
            ).hexdigest()
            async with self._job_lock:
                job_id = uuid.uuid4().hex
                job = _EnrollmentJob(
                    id=job_id,
                    actor_user_id=actor_user_id,
                    root_path=root_path,
                    root_identity=root_identity,
                    relative_path=relative_path or root_path.name,
                )
                self._jobs[job_id] = job
                job.task = asyncio.create_task(self._run_preview(job))
            if job.task is not None:
                await job.task
                if job.state == "ready":
                    edits = [
                        {
                            "folder": p.folder,
                            "skip": False,
                            "status": "active",
                            "employee_id": p.employee_id,
                            "email": p.email,
                            "consent_state": "lawful_basis",
                            "consent_at": _utc_now(),
                            "notice_version": "internal-directory",
                            "consent_basis_note": "IIHS employee directory",
                            "exclude_photos": [],
                        }
                        for p in job.people
                        if not p.skipped and p.usable_photos > 0
                    ]
                    if edits:
                        await asyncio.to_thread(
                            self.apply_enrollment,
                            job_id=job.id,
                            actor_user_id=actor_user_id,
                            request_id=None,
                            edits=edits,
                        )
                        self._clear_pending_enrollment()
                        try:
                            await self.start_scan(rescan_all=False)
                        except (ScanConflict, EnrollmentUnavailable, KeyError, OSError, sqlite3.Error):
                            pass
                    else:
                        self._clear_pending_enrollment()
                else:
                    self._clear_pending_enrollment()
        except Exception:
            log.warning("Could not resume interrupted facial enrollment", exc_info=True)

    @staticmethod
    def _log_resume_failure(task: asyncio.Task) -> None:
        if task.cancelled():
            return
        error = task.exception()
        if error is not None:
            log.error(
                "Interrupted face scan recovery failed",
                exc_info=(type(error), error, error.__traceback__),
            )

    async def close(self) -> None:
        jobs = [job for job in self._jobs.values() if job.state in {"queued", "running"}]
        for job in jobs:
            job.cancel_event.set()
        tasks = [job.task for job in jobs if job.task is not None]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=False)
        if self._resume_task is not None and not self._resume_task.done():
            await asyncio.gather(self._resume_task, return_exceptions=True)
        if self._retention_task is not None and not self._retention_task.done():
            self._retention_task.cancel()
            await asyncio.gather(self._retention_task, return_exceptions=True)
        if self._scan_process is not None:
            await self.stop_scan(stop_external=False)
        self.worker_state = "idle"

    def is_enabled(self) -> bool:
        if self._kill_switching:
            return False
        if self.database_path is None:
            return True
        with connect(self.config) as connection:
            row = connection.execute(
                "SELECT value FROM pipeline_meta WHERE key='face_kill_switch'"
            ).fetchone()
        return row is None or row["value"] != "true"

    def _require_enabled_in_transaction(self, connection: sqlite3.Connection) -> None:
        if self._kill_switching:
            raise EnrollmentUnavailable("Face indexing is disabled")
        row = connection.execute(
            "SELECT value FROM pipeline_meta WHERE key='face_kill_switch'"
        ).fetchone()
        if row is not None and row["value"] == "true":
            raise EnrollmentUnavailable("Face indexing is disabled")

    def _enrollment_summary(self) -> dict:
        if not self._jobs:
            return {"state": "idle", "done": 0, "total": 0, "relative_path": None}
        latest = list(self._jobs.values())[-1]
        return {
            "state": latest.state,
            "done": latest.done,
            "total": latest.total,
            "relative_path": latest.relative_path,
        }

    def status(self) -> dict:
        if self.database_path is None:
            raise RuntimeError("Face service has not been initialized")
        scan = self._scan_state()
        return {
            "enabled": self.is_enabled(),
            "model_id": self.model_id,
            "counts": status_counts(self.config),
            "worker_state": scan.get("state", self.worker_state),
            "scan": scan,
        }

    def list_audit_events(self, *, limit: int, offset: int) -> tuple[list[dict], int]:
        with connect(self.config) as connection:
            total = connection.execute("SELECT COUNT(*) FROM face_audit").fetchone()[0]
            rows = connection.execute(
                "SELECT actor_user_id,action,target_person_id,request_id,created_at "
                "FROM face_audit ORDER BY id DESC LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
        return [dict(row) for row in rows], total

    def get_retention_policy(self) -> dict:
        with connect(self.config) as connection:
            policy_row = connection.execute(
                "SELECT value FROM pipeline_meta WHERE key='retention_policy'"
            ).fetchone()
            last_run_row = connection.execute(
                "SELECT value FROM pipeline_meta WHERE key='retention_last_run'"
            ).fetchone()
        policy = {"former_employee_days": None, "review_detection_days": None}
        if policy_row is not None:
            try:
                stored = json.loads(policy_row["value"])
            except (TypeError, json.JSONDecodeError):
                raise ValueError("Stored face retention policy is invalid")
            if not isinstance(stored, dict):
                raise ValueError("Stored face retention policy is invalid")
            for key in policy:
                value = stored.get(key)
                if value is not None and (
                    type(value) is not int or not 1 <= value <= 3650
                ):
                    raise ValueError("Stored face retention policy is invalid")
                policy[key] = value
        last_run = None
        if last_run_row is not None:
            try:
                value = json.loads(last_run_row["value"])
            except (TypeError, json.JSONDecodeError):
                raise ValueError("Stored face retention status is invalid")
            if not isinstance(value, dict):
                raise ValueError("Stored face retention status is invalid")
            last_run = value
        return {
            **policy,
            "last_run": last_run,
            "last_error": self._retention_error,
        }

    def set_retention_policy(
        self,
        *,
        former_employee_days: int | None,
        review_detection_days: int | None,
        actor_user_id: str,
        request_id: str | None,
    ) -> dict:
        for value in (former_employee_days, review_detection_days):
            if value is not None and not 1 <= value <= 3650:
                raise ValueError("Retention days must be between 1 and 3650")
        policy = {
            "former_employee_days": former_employee_days,
            "review_detection_days": review_detection_days,
        }
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                connection.execute(
                    "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('retention_policy',?,?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    (json.dumps(policy, separators=(",", ":"), sort_keys=True), _utc_now()),
                )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="face_retention.policy_updated",
                    request_id=request_id,
                    details=policy,
                )
                connection.commit()
            except (sqlite3.Error, ValueError):
                connection.rollback()
                raise
        return self.get_retention_policy()

    def run_retention_purge(
        self,
        *,
        actor_user_id: str,
        request_id: str | None,
    ) -> dict:
        policy = self.get_retention_policy()
        former_days = policy["former_employee_days"]
        review_days = policy["review_detection_days"]
        if former_days is None and review_days is None:
            return {"former_people_purged": 0, "review_detections_purged": 0}
        if not self.is_enabled():
            return {"former_people_purged": 0, "review_detections_purged": 0}
        now = datetime.now(timezone.utc)
        former_cutoff = (
            (now - timedelta(days=former_days)).isoformat() if former_days is not None else None
        )
        review_cutoff = (
            (now - timedelta(days=review_days)).isoformat() if review_days is not None else None
        )
        former_purged = 0
        review_purged = 0
        hard_negatives_purged = 0
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                if former_cutoff is not None:
                    people = connection.execute(
                        "SELECT id FROM people WHERE status='former' AND former_at IS NOT NULL "
                        "AND former_at<=? ORDER BY former_at,id",
                        (former_cutoff,),
                    ).fetchall()
                    for person in people:
                        connection.execute("DELETE FROM people WHERE id=?", (person["id"],))
                        audit(
                            connection,
                            actor_user_id=actor_user_id,
                            action="face_retention.former_person_purged",
                            request_id=request_id,
                            target_person_id=person["id"],
                            details={"retention_days": former_days},
                        )
                        former_purged += 1
                if review_cutoff is not None:
                    detections = connection.execute(
                        "SELECT d.id,d.person_id FROM detections d "
                        "WHERE d.status IN ('review','rejected') AND d.created_at<=? "
                        "ORDER BY d.created_at,d.id",
                        (review_cutoff,),
                    ).fetchall()
                    for detection in detections:
                        connection.execute(
                            "DELETE FROM detections WHERE id=?", (detection["id"],)
                        )
                        audit(
                            connection,
                            actor_user_id=actor_user_id,
                            action="face_retention.review_detection_purged",
                            request_id=request_id,
                            target_person_id=detection["person_id"],
                            details={"detection_id": detection["id"], "retention_days": review_days},
                        )
                        review_purged += 1
                    cursor = connection.execute(
                        "DELETE FROM face_hard_negatives WHERE created_at<=?",
                        (review_cutoff,),
                    )
                    hard_negatives_purged = max(0, int(cursor.rowcount or 0))
                result = {
                    "former_people_purged": former_purged,
                    "review_detections_purged": review_purged,
                    "hard_negatives_purged": hard_negatives_purged,
                    "completed_at": _utc_now(),
                }
                connection.execute(
                    "INSERT INTO pipeline_meta(key,value,updated_at) "
                    "VALUES('retention_last_run',?,?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    (json.dumps(result, separators=(",", ":"), sort_keys=True), result["completed_at"]),
                )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="face_retention.purge_completed",
                    request_id=request_id,
                    details={
                        "former_people_purged": former_purged,
                        "review_detections_purged": review_purged,
                        "hard_negatives_purged": hard_negatives_purged,
                    },
                )
                connection.commit()
            except (sqlite3.Error, ValueError):
                connection.rollback()
                raise
        return result

    async def reset_face_data(
        self,
        *,
        actor_user_id: str,
        request_id: str | None,
    ) -> dict:
        """Clear all enrolled people, embeddings, and scan detections while keeping faces enabled."""
        await self._stop_scan_for_purge()
        for job in list(self._jobs.values()):
            job.cancel_event.set()
            if job.task is not None and not job.task.done():
                job.task.cancel()
                await asyncio.gather(job.task, return_exceptions=True)
        self._jobs.clear()

        def _clear_tables() -> tuple[int, int]:
            with connect(self.config) as connection:
                connection.execute("BEGIN IMMEDIATE")
                people_count = connection.execute("SELECT COUNT(*) FROM people").fetchone()[0]
                media_count = connection.execute("SELECT COUNT(*) FROM media_files").fetchone()[0]
                for table in (
                    "review",
                    "detections",
                    "face_hard_negatives",
                    "enrollment_images",
                    "enrollment_sources",
                    "people",
                    "media_files",
                ):
                    connection.execute(f"DELETE FROM {table}")
                connection.execute(
                    "DELETE FROM pipeline_meta WHERE key IN ('media_scan', 'pending_enrollment', 'watched_enrollment_root')"
                )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    request_id=request_id,
                    action="face_data.reset",
                    details={"cleared_people": people_count, "cleared_media": media_count},
                )
                connection.commit()
                return int(people_count), int(media_count)

        cleared_people, cleared_media = await asyncio.to_thread(_clear_tables)
        return {
            "reset": True,
            "cleared_people": cleared_people,
            "cleared_media": cleared_media,
        }

    async def kill_switch(
        self,
        *,
        confirmation: str,
        actor_user_id: str,
        request_id: str | None,
    ) -> dict:
        if confirmation != "PURGE ALL FACE DATA":
            raise EnrollmentError("Typed confirmation did not match")
        if self._kill_switching:
            raise ScanUnavailable("The face-data purge is already in progress")
        if not self.is_enabled():
            if not self._kill_switch_complete:
                self._kill_switching = True
                try:
                    self._finalize_kill_switch_storage()
                    self._kill_switch_complete = True
                finally:
                    self._kill_switching = False
            return {"enabled": False, "purged_people": 0, "purged_media": 0}
        self._kill_switching = True
        self._retention_paused = True
        complete = False
        try:
            await self._stop_scan_for_purge()
            jobs = [
                job for job in self._jobs.values()
                if job.state in {"queued", "running"}
            ]
            for job in jobs:
                job.cancel_event.set()
            job_tasks = [job.task for job in jobs if job.task is not None]
            if job_tasks:
                await asyncio.gather(*job_tasks, return_exceptions=False)
            with connect(self.config) as connection:
                connection.execute("PRAGMA secure_delete=ON")
                connection.execute("BEGIN IMMEDIATE")
                try:
                    people_count = connection.execute(
                        "SELECT COUNT(*) FROM people"
                    ).fetchone()[0]
                    media_count = connection.execute(
                        "SELECT COUNT(*) FROM media_files"
                    ).fetchone()[0]
                    connection.execute("DELETE FROM people")
                    connection.execute("DELETE FROM media_files")
                    connection.execute("DELETE FROM pipeline_meta")
                    connection.execute(
                        "INSERT INTO pipeline_meta(key,value,updated_at) "
                        "VALUES('face_kill_switch','true',?)",
                        (_utc_now(),),
                    )
                    audit(
                        connection,
                        actor_user_id=actor_user_id,
                        action="face_kill_switch.activated",
                        request_id=request_id,
                        details={
                            "purged_people": people_count,
                            "purged_media": media_count,
                        },
                    )
                    connection.commit()
                except (sqlite3.Error, ValueError):
                    connection.rollback()
                    raise
                self._finalize_kill_switch_storage()
                complete = True
            self._scan_control_path.unlink(missing_ok=True)
            return {
                "enabled": False,
                "purged_people": people_count,
                "purged_media": media_count,
            }
        finally:
            self._kill_switching = False
            self._kill_switch_complete = complete
            self._retention_paused = False

    def _finalize_kill_switch_storage(self) -> None:
        with connect(self.config) as connection:
            connection.execute("PRAGMA secure_delete=ON")
            checkpoint = connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
            if checkpoint is None or checkpoint[0] != 0:
                raise sqlite3.OperationalError(
                    "Could not checkpoint the face database after purge"
                )
            connection.execute("VACUUM")

    async def _stop_scan_for_purge(self) -> None:
        await self.stop_scan()
        for _ in range(75):
            state = self._scan_state()
            active = state.get("state") in {"queued", "scanning", "paused", "stopping"}
            worker_alive = self._pid_is_alive(state.get("worker_pid"))
            if not active and not worker_alive:
                return
            await asyncio.sleep(0.2)
        raise ScanUnavailable(
            "The active face worker did not stop; the biometric purge was not started"
        )

    def _scan_state(self) -> dict:
        return _scan_state(self.config)

    def scan_status(self) -> dict:
        if self.database_path is None:
            raise RuntimeError("Face service has not been initialized")
        return self._scan_state()

    def audit_person_search(
        self,
        *,
        actor_user_id: str,
        request_id: str | None,
        people_ids: list[str],
        people_mode: str,
        exclude_people: list[str],
    ) -> None:
        with connect(self.config) as connection:
            connection.execute("BEGIN")
            try:
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="person_search",
                    request_id=request_id,
                    details={
                        "people": people_ids,
                        "people_mode": people_mode,
                        "exclude_people": exclude_people,
                    },
                )
                connection.commit()
            except sqlite3.Error:
                connection.rollback()
                raise

    def audit_media_faces_view(self, *, actor_user_id: str, request_id: str | None) -> None:
        with connect(self.config) as connection:
            connection.execute("BEGIN")
            try:
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="media_faces.viewed",
                    request_id=request_id,
                )
                connection.commit()
            except sqlite3.Error:
                connection.rollback()
                raise

    def reject_search_match(
        self,
        *,
        actor_user_id: str,
        request_id: str | None,
        root_id: str,
        relative_path: str,
        size: int,
        mtime_ns: int,
        person_id: str,
    ) -> int:
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                detection_count = connection.execute(
                    "SELECT COUNT(*) FROM detections d "
                    "JOIN media_files m ON m.id=d.media_id "
                    "JOIN people p ON p.id=d.person_id "
                    "WHERE m.root_id=? AND m.relative_path=? AND m.size=? AND m.mtime_ns=? "
                    "AND m.status='done' AND d.person_id=? AND d.status IN ('auto','confirmed') "
                    "AND p.status='active' AND p.consent_state IN ('consented','lawful_basis')",
                    (root_id, relative_path, size, mtime_ns, person_id),
                ).fetchone()[0]
                if not detection_count:
                    raise KeyError("Person match was not found")
                connection.execute(
                    "UPDATE detections SET status='rejected',reviewed_by=?,embedding=NULL "
                    "WHERE person_id=? AND status IN ('auto','confirmed') AND media_id IN ("
                    "SELECT m.id FROM media_files m WHERE m.root_id=? AND m.relative_path=? "
                    "AND m.size=? AND m.mtime_ns=? AND m.status='done')",
                    (actor_user_id, person_id, root_id, relative_path, size, mtime_ns),
                )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="search_match.rejected",
                    request_id=request_id,
                    target_person_id=person_id,
                    details={"detection_count": detection_count},
                )
                connection.commit()
                return detection_count
            except (KeyError, sqlite3.Error):
                connection.rollback()
                raise

    async def resume_interrupted_scan(self) -> dict | None:
        state = self._scan_state()
        resumable = (
            state.get("state") == "scanning" and not state.get("stop_requested")
        ) or (
            state.get("state") == "stopped"
            and state.get("resume_on_restart") is True
            and not state.get("stop_requested")
        ) or (
            state.get("state") == "paused"
            and state.get("resume_reason") == "models_missing"
            and state.get("resume_on_restart") is True
        )
        if not resumable:
            return None
        worker_pid = state.get("worker_pid")
        parent_pid = state.get("parent_pid")
        if self._pid_is_alive(worker_pid) or self._pid_is_alive(parent_pid):
            return None
        if not all(
            path.is_file() for path in model_paths(self.config.model_dir, profile=self.config.model_profile)
        ):
            state.update({
                "state": "paused",
                "message": "Pinned face models are not installed; the interrupted scan was not resumed",
                "resume_on_restart": True,
                "resume_reason": "models_missing",
            })
            _write_scan_state(self.config, state)
            return state
        try:
            return await self.start_scan(
                person_id=state.get("person_id"),
                rescan_all=bool(state.get("rescan_all")),
            )
        except ScanConflict as exc:
            log.info("Interrupted face scan was not resumed (%s)", str(exc))
            return None
        except ScanUnavailable as exc:
            current = self._scan_state()
            if current.get("state") in {"queued", "scanning", "paused"}:
                current.update({
                    "state": "paused",
                    "message": str(exc),
                    "finished_at": _utc_now(),
                })
                _write_scan_state(self.config, current)
            log.warning("Interrupted face scan could not resume (%s)", str(exc))
            return self._scan_state()

    async def start_scan(
        self,
        *,
        person_id: str | None = None,
        rescan_all: bool = False,
    ) -> dict:
        if self.database_path is None:
            raise RuntimeError("Face service has not been initialized")
        if not self.is_enabled():
            raise ScanUnavailable("Face indexing is disabled")
        if self.settings_service is None:
            raise ScanUnavailable("Configured sources cannot be verified")
        async with self._job_lock:
            if not self.is_enabled():
                raise ScanUnavailable("Face indexing is disabled")
            if self._scan_process is not None:
                if self._scan_process.poll() is None:
                    raise ScanConflict("A media scan is already running")
                if (self._scan_monitor_task is not None
                        and not self._scan_monitor_task.done()):
                    await self._scan_monitor_task
            if self.index_job is not None:
                owner_state = self.index_job.snapshot().get("state")
                if owner_state not in {None, "idle", "completed", "failed", "stopped"}:
                    raise ScanConflict("The DigUp index owner is busy; media scanning is paused")
            if any(job.state in {"queued", "running"} for job in self._jobs.values()):
                raise ScanConflict("An enrollment preview is running")
            engine = self.settings_service.engine_settings()
            if not engine.roots:
                raise ScanUnavailable("No configured source roots are available")
            if person_id is not None:
                with connect(self.config) as connection:
                    person = connection.execute(
                        "SELECT id FROM people WHERE id=? AND status='active' "
                        "AND consent_state IN ('consented','lawful_basis')",
                        (person_id,),
                    ).fetchone()
                if person is None:
                    raise KeyError("Person was not found or is not eligible for media scanning")
            previous_state = self._scan_state()
            expected_job_id = None
            if previous_state.get("state") in {"queued", "scanning", "paused"}:
                worker_pid = previous_state.get("worker_pid")
                parent_pid = previous_state.get("parent_pid")
                if self._pid_is_alive(worker_pid) or (
                    worker_pid is None and self._pid_is_alive(parent_pid)
                ):
                    raise ScanConflict("A media scan is already running")
                expected_job_id = previous_state.get("job_id")
            self.config.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
            self._scan_stop_requested = False
            job_id = uuid.uuid4().hex
            state = {
                "state": "queued", "done": 0, "total": 0, "detections": 0,
                "errors": 0, "message": None, "person_id": person_id,
                "rescan_all": rescan_all, "started_at": _utc_now(), "finished_at": None,
                "job_id": job_id, "parent_pid": os.getpid(), "worker_pid": None,
                "priority_lowered": False, "stop_requested": False,
                "resume_on_restart": False,
            }
            try:
                _claim_scan(self.config, state, expected_job_id=expected_job_id)
            except ScanAlreadyClaimed as exc:
                raise ScanConflict(str(exc)) from exc
            try:
                self._write_scan_control({
                    "stop": False, "pause": False,
                    "stop_requested": False, "resume_on_restart": False,
                })
            except ScanUnavailable:
                state.update({
                    "state": "failed",
                    "message": "Media scan control could not be initialized",
                    "errors": 1,
                    "finished_at": _utc_now(),
                })
                _write_scan_state(self.config, state)
                raise
            backend_root = Path(__file__).resolve().parents[2]
            args = [
                sys.executable, "-m", "app.faces.worker",
                "--index-dir", str(engine.index_dir),
                "--control-file", str(self._scan_control_path),
                "--parent-pid", str(os.getpid()),
            ]
            for root in engine.roots:
                args.extend(("--root", str(root)))
            for exclusion in engine.excluded_folders:
                args.extend(("--exclude", str(exclusion)))
            for extension in engine.excluded_extensions:
                args.extend(("--exclude-ext", extension))
            if person_id is not None:
                args.extend(("--person-id", person_id))
            if rescan_all:
                args.append("--rescan-all")
            args.extend(("--job-id", job_id))
            environment = {
                key: os.environ[key]
                for key in ("PATH", "HOME", "TMPDIR", "TEMP", "LANG", "LC_ALL", "LC_CTYPE")
                if key in os.environ
            }
            environment.update({
                "PYTHONPATH": str(backend_root),
                "IIHS_FACES_DIR": str(self.config.data_dir),
                "IIHS_FACES_KEY": base64.urlsafe_b64encode(self.config.encryption_key).decode("ascii"),
                "IIHS_FACES_MAX_THREADS": str(self.config.max_threads),
                "IIHS_FACES_NICE": str(self.config.worker_nice),
                "IIHS_FACES_MIN_FACE_SIZE": str(self.config.min_face_size),
                "IIHS_FACES_MIN_SHARPNESS": str(self.config.min_sharpness),
                "IIHS_FACES_MIN_DETECTOR_SCORE": str(self.config.min_detector_score),
                "IIHS_FACES_DETECTOR_FLOOR_SCORE": str(self.config.detector_floor_score),
                "IIHS_FACES_PROFILE_POSE_RATIO": str(self.config.profile_pose_ratio),
                "IIHS_FACES_SAME_PERSON_MIN_SIMILARITY": str(
                    self.config.same_person_min_similarity
                ),
                "IIHS_FACES_DUPLICATE_WARNING_SIMILARITY": str(
                    self.config.duplicate_warning_similarity
                ),
                "IIHS_FACES_MODEL": self.config.model_profile,
                "IIHS_FACES_DET_SIZE": str(self.config.det_size),
                "IIHS_FACES_AUTO_ACCEPT_MARGIN": str(self.config.auto_accept_margin),
                "IIHS_FACES_SCAN_VIDEOS": "true" if self.config.scan_videos else "false",
            })
            if self.config.auto_accept_threshold is not None:
                environment["IIHS_FACES_AUTO_ACCEPT_THRESHOLD"] = str(self.config.auto_accept_threshold)
            if "IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS" in os.environ:
                environment["IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS"] = os.environ[
                    "IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS"
                ]
            if "IIHS_FACES_ORT_PROVIDERS" in os.environ:
                environment["IIHS_FACES_ORT_PROVIDERS"] = os.environ["IIHS_FACES_ORT_PROVIDERS"]
            try:
                self._scan_process = subprocess.Popen(
                    args,
                    cwd=backend_root,
                    env=environment,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    close_fds=True,
                )
            except OSError as exc:
                state.update({
                    "state": "failed",
                    "message": "Media scan worker could not start",
                    "errors": 1,
                    "finished_at": _utc_now(),
                })
                _write_scan_state(self.config, state)
                self._scan_process = None
                raise ScanUnavailable("Media scan worker could not start") from exc
            self._set_scan_worker_pid(job_id, self._scan_process.pid)
            self._scan_monitor_task = asyncio.create_task(
                self._monitor_scan(self._scan_process, job_id)
            )
            return self._scan_state()

    @staticmethod
    def _pid_is_alive(value) -> bool:
        if not isinstance(value, int) or value <= 0:
            return False
        try:
            os.kill(value, 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        return True

    def _set_scan_worker_pid(self, job_id: str, worker_pid: int) -> None:
        state = self._scan_state()
        if state.get("job_id") != job_id:
            return
        state["worker_pid"] = worker_pid
        _write_scan_state(self.config, state)

    def _write_scan_control(self, value: dict) -> None:
        if self.config.data_dir.is_symlink() or self._scan_control_path.is_symlink():
            raise ScanUnavailable("Media scan control path has an uncertain identity")
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
        try:
            descriptor = os.open(self._scan_control_path, flags, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(value, handle, separators=(",", ":"), sort_keys=True)
                handle.flush()
                os.fsync(handle.fileno())
        except OSError as exc:
            raise ScanUnavailable("Media scan control could not be updated") from exc

    async def _monitor_scan(self, process: subprocess.Popen, job_id: str) -> None:
        try:
            while process.poll() is None:
                owner_state = (
                    self.index_job.snapshot().get("state")
                    if self.index_job is not None else "idle"
                )
                busy = owner_state not in {None, "idle", "completed", "failed", "stopped"}
                if (not self._scan_stop_requested
                        and _read_control(self._scan_control_path).get("stop") is not True):
                    self._write_scan_control({
                        "stop": False, "pause": busy,
                        "stop_requested": False, "resume_on_restart": False,
                    })
                await asyncio.sleep(0.5)
            return_code = await asyncio.to_thread(process.wait)
            state = self._scan_state()
            safety_paused = (
                return_code == 0
                and state.get("state") == "paused"
                and state.get("finished_at") is not None
                and bool(state.get("message"))
            )
            if (state.get("job_id") == job_id
                    and not safety_paused
                    and state.get("state") in {"queued", "scanning", "paused"}):
                state.update({
                    "state": "failed",
                    "message": state.get("message") or "Media scan worker exited before completing",
                    "errors": int(state.get("errors", 0)) + 1,
                    "finished_at": _utc_now(),
                })
                _write_scan_state(self.config, state)
            if return_code != 0:
                log.warning("Face media worker exited with code %s", return_code)
        except ScanUnavailable:
            log.exception("Face media worker coordination failed")
            if process.poll() is None:
                process.terminate()
                await asyncio.to_thread(process.wait)
            state = self._scan_state()
            if state.get("job_id") == job_id:
                state.update({
                    "state": "failed",
                    "message": "Media scan coordination failed",
                    "errors": int(state.get("errors", 0)) + 1,
                    "finished_at": _utc_now(),
                })
                _write_scan_state(self.config, state)
        finally:
            if self._scan_process is process:
                self._scan_process = None

    async def stop_scan(self, *, stop_external: bool = True) -> dict:
        process = self._scan_process
        state = self._scan_state()
        active = state.get("state") in {"queued", "scanning", "paused", "stopping"}
        if process is None or process.poll() is not None:
            if stop_external and active:
                state.update({
                    "state": "stopping",
                    "stop_requested": True,
                    "resume_on_restart": False,
                })
                _write_scan_state(self.config, state)
                self._write_scan_control({
                    "stop": True, "pause": False,
                    "stop_requested": True, "resume_on_restart": False,
                })
            return self._scan_state()
        self._scan_stop_requested = True
        if stop_external:
            state.update({
                "state": "stopping",
                "stop_requested": True,
                "resume_on_restart": False,
            })
        else:
            explicitly_stopped = state.get("stop_requested") is True
            state["resume_on_restart"] = (
                state.get("state") == "scanning" and not explicitly_stopped
            )
        _write_scan_state(self.config, state)
        self._write_scan_control({
            "stop": True, "pause": False,
            "stop_requested": state.get("stop_requested", False),
            "resume_on_restart": state.get("resume_on_restart", False),
        })
        try:
            await asyncio.wait_for(asyncio.to_thread(process.wait), timeout=10)
        except asyncio.TimeoutError:
            process.terminate()
            try:
                await asyncio.wait_for(asyncio.to_thread(process.wait), timeout=3)
            except asyncio.TimeoutError:
                process.kill()
                await asyncio.to_thread(process.wait)
        if self._scan_monitor_task is not None and not self._scan_monitor_task.done():
            await self._scan_monitor_task
        return self._scan_state()

    async def start_enrollment(
        self,
        *,
        root_id: str,
        relative_path: str,
        actor_user_id: str,
    ) -> dict:
        if self.database_path is None:
            raise RuntimeError("Face service has not been initialized")
        if not self.is_enabled():
            raise EnrollmentUnavailable("Face indexing is disabled")
        async with self._job_lock:
            if not self.is_enabled():
                raise EnrollmentUnavailable("Face indexing is disabled")
            self._expire_jobs()
            if any(job.state in {"queued", "running"} for job in self._jobs.values()):
                raise EnrollmentConflict("Another enrollment preview is already running")
            root_path, volume_path, label, safe_relative_path = self._resolve_selection(
                root_id, relative_path
            )
            exclusion = self._validate_source_separation(
                root_path, volume_path=volume_path, label=label
            )
            if exclusion is not None:
                raise EnrollmentConflict(
                    "The enrollment folder is inside an indexed source. Add it as an exclusion before previewing.",
                    directory_ref=exclusion,
                    action="add_exclusion",
                )
            root_identity = hashlib.sha256(
                os.path.normcase(str(root_path)).encode("utf-8")
            ).hexdigest()
            job_id = uuid.uuid4().hex
            job = _EnrollmentJob(
                id=job_id,
                actor_user_id=actor_user_id,
                root_path=root_path,
                root_identity=root_identity,
                relative_path=safe_relative_path,
            )
            self._jobs[job_id] = job
            try:
                self._save_pending_enrollment(
                    root_id=root_id,
                    relative_path=relative_path,
                    actor_user_id=actor_user_id,
                    root_path=root_path,
                )
            except (OSError, sqlite3.Error):
                pass
            job.task = asyncio.create_task(self._run_preview(job))
            return self._job_public(job)

    def _resolve_selection(self, root_id: str, relative_path: str) -> tuple[Path, Path, str, str]:
        if self.settings_service is None:
            raise EnrollmentUnavailable("Folder browser is unavailable")
        if "\\" in relative_path or "\x00" in relative_path:
            raise EnrollmentError("relative_path must use safe POSIX folder names")
        if relative_path in {"", "."}:
            parts: tuple[str, ...] = ()
        else:
            parsed = PurePosixPath(relative_path)
            if parsed.is_absolute() or any(part in {"", ".", ".."} for part in parsed.parts):
                raise EnrollmentError("relative_path is invalid")
            parts = parsed.parts
        browser = self.settings_service.browser
        listing = browser.browse(volume_ref=root_id)
        reference = listing["current"]["ref"]
        current_relative = "."
        for component in parts:
            listing = browser.browse(directory_ref=reference)
            entry = next((item for item in listing["entries"] if item["name"] == component), None)
            if entry is None:
                raise DirectoryUnavailable("Enrollment folder was not found in the selected location")
            reference = entry["ref"]
            current_relative = entry["relative_path"]
        root_path, volume_path, label = browser.resolve(reference)
        try:
            with os.scandir(root_path):
                pass
        except OSError as exc:
            raise EnrollmentUnavailable("Enrollment folder cannot be read") from exc
        return root_path, volume_path, label, current_relative

    def _validate_source_separation(
        self,
        enrollment_root: Path,
        *,
        volume_path: Path,
        label: str,
    ) -> str | None:
        if self.settings_service is None:
            raise EnrollmentUnavailable("Configured source roots cannot be verified")
        try:
            engine = self.settings_service.engine_settings()
            source_roots: list[Path] = []
            first_error: Exception | None = None
            for path in engine.roots:
                if path.is_symlink():
                    raise OSError("Configured source identity cannot be verified")
                try:
                    source_roots.append(self._verified_source_path(path))
                except OSError as exc:
                    if first_error is None:
                        first_error = exc
            if engine.roots and not source_roots and first_error is not None:
                raise first_error
            exclusions: list[Path] = []
            for path in engine.excluded_folders:
                if path.is_symlink():
                    raise OSError("Configured exclusion identity cannot be verified")
                try:
                    exclusions.append(self._verified_source_path(path))
                except OSError:
                    continue
        except (OSError, RuntimeError, ValueError) as exc:
            raise EnrollmentUnavailable(
                "A configured source or exclusion is unavailable; enrollment is paused"
            ) from exc

        needing_exclusion = False
        for source_root in source_roots:
            if _inside(enrollment_root, source_root):
                if any(_inside(enrollment_root, exclusion) for exclusion in exclusions):
                    continue
                if enrollment_root == source_root:
                    raise EnrollmentConflict(
                        "The enrollment folder is itself an indexed source and cannot be excluded. "
                        "Choose a child folder or move it outside indexed sources.",
                        action="move_enrollment_folder",
                    )
                needing_exclusion = True
            elif _inside(source_root, enrollment_root):
                raise EnrollmentConflict(
                    "The enrollment folder contains an indexed source. Choose a narrower folder "
                    "or move it outside indexed sources.",
                    action="move_enrollment_folder",
                )
        if not needing_exclusion:
            return None
        try:
            return self.settings_service.browser.issue_root_directory(
                enrollment_root, volume_path, label
            )
        except DirectoryUnavailable as exc:
            raise EnrollmentUnavailable(
                "The enrollment folder reference could not be safely refreshed"
            ) from exc

    @staticmethod
    def _verified_source_path(path: Path) -> Path:
        if path.is_symlink():
            raise OSError("Configured source identity cannot be verified")
        resolved = Path(path).resolve(strict=True)
        if not resolved.is_dir():
            raise OSError("Configured source is not a directory")
        with os.scandir(resolved):
            pass
        return resolved

    async def _run_preview(self, job: _EnrollmentJob) -> None:
        job.state = "running"
        self.worker_state = "enrollment_preview"
        loop = asyncio.get_running_loop()

        def update_progress(done: int, total: int) -> None:
            loop.call_soon_threadsafe(self._set_progress, job.id, done, total)

        try:
            adapter = await self._get_adapter()
            prepared = await asyncio.to_thread(
                prepare_enrollment,
                job.root_path,
                root_identity=job.root_identity,
                config=self.config,
                adapter=adapter,
                progress=update_progress,
                cancelled=job.cancel_event,
            )
            existing = await asyncio.to_thread(self._existing_embeddings, adapter.model_id)
            flag_existing_similarities(
                prepared, existing, self.config.duplicate_warning_similarity
            )
            job.prepared = prepared
            job.state = "ready"
        except (
            EnrollmentError, FaceCryptoError, FaceModelUnavailable, OSError,
            RuntimeError, ValueError, sqlite3.Error,
        ) as exc:
            job.error = str(exc) if isinstance(exc, (EnrollmentError, FaceModelUnavailable)) else (
                "Enrollment preview failed because a configured resource was unavailable"
            )
            job.state = "failed"
        except Exception:
            logging.getLogger(__name__).exception("Unexpected error during enrollment preview")
            job.error = "Enrollment preview failed unexpectedly"
            job.state = "failed"
        finally:
            self.worker_state = "idle"

    def _set_progress(self, job_id: str, done: int, total: int) -> None:
        job = self._jobs.get(job_id)
        if job is not None and job.state == "running":
            job.done = done
            job.total = total

    async def _get_adapter(self):
        if self._adapter is not None:
            return self._adapter
        async with self._adapter_lock:
            if self._adapter is None:
                from app.faces.adapter import create_adapter

                self._adapter = create_adapter(self.config)
        return self._adapter

    def _existing_embeddings(self, model_id: str) -> list[tuple[str, tuple[float, ...]]]:
        crypto = FaceCrypto(self.config.encryption_key)
        result = []
        with connect(self.config) as connection:
            rows = connection.execute(
                "SELECT image.id, image.embedding FROM enrollment_images AS image "
                "JOIN people ON people.id = image.person_id "
                "WHERE image.accepted = 1 AND image.embedding IS NOT NULL AND image.model_id = ? "
                "AND people.status = 'active' AND people.consent_state IN ('consented','lawful_basis')",
                (model_id,),
            ).fetchall()
        for row in rows:
            raw = crypto.decrypt(
                row["embedding"], associated_data=f"embedding:{row['id']}".encode()
            )
            if len(raw) % 4:
                raise FaceCryptoError("Encrypted enrollment embedding has an invalid shape")
            vector = struct.unpack(f"<{len(raw) // 4}f", raw)
            if not all(math.isfinite(value) for value in vector):
                raise FaceCryptoError("Encrypted enrollment embedding contains invalid values")
            result.append((row["id"], tuple(vector)))
        return result

    def latest_enrollment_job(self, actor_user_id: str) -> dict | None:
        self._expire_jobs()
        if not self._jobs:
            return None
        for job in reversed(list(self._jobs.values())):
            if job.actor_user_id == actor_user_id:
                return self._job_public(job)
            if job.state in {"queued", "running", "ready"}:
                return {
                    "state": job.state,
                    "total_files": job.total,
                    "processed_files": job.done,
                }
        return None

    def get_job(self, job_id: str, actor_user_id: str) -> dict | None:
        self._expire_jobs()
        job = self._jobs.get(job_id)
        if job is None or job.actor_user_id != actor_user_id:
            return None
        return self._job_public(job)

    @staticmethod
    def _job_public(job: _EnrollmentJob) -> dict:
        return {
            "id": job.id,
            "state": job.state,
            "progress": {"done": job.done, "total": job.total},
            "error": job.error,
            "relative_path": job.relative_path,
            "people": job.prepared.people if job.prepared is not None else [],
            "apply_result": job.apply_result,
        }

    def get_crop(self, crop_id: str) -> bytes | None:
        for job in self._jobs.values():
            if job.prepared is None:
                continue
            photo = job.prepared.photos.get(crop_id)
            if photo is not None and photo.crop is not None:
                return photo.crop
        with connect(self.config) as connection:
            row = connection.execute(
                "SELECT crop FROM enrollment_images WHERE id = ? AND accepted = 1 AND crop IS NOT NULL",
                (crop_id,),
            ).fetchone()
        if row is None:
            return None
        return FaceCrypto(self.config.encryption_key).decrypt(
            row["crop"], associated_data=f"crop:{crop_id}".encode()
        )

    def apply_enrollment(
        self,
        *,
        job_id: str,
        actor_user_id: str,
        request_id: str | None,
        edits: list[dict],
    ) -> dict:
        if not self.is_enabled():
            raise EnrollmentUnavailable("Face indexing is disabled")
        job = self._jobs.get(job_id)
        if job is None or job.actor_user_id != actor_user_id:
            raise KeyError("Enrollment job was not found")
        if job.state == "applied" and job.apply_result is not None:
            with connect(self.config) as connection:
                connection.execute("BEGIN IMMEDIATE")
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="enrollment.apply.replayed",
                    request_id=request_id,
                    details={"job_id": job.id},
                )
                connection.commit()
            return job.apply_result
        if job.state != "ready" or job.prepared is None:
            raise EnrollmentConflict("Enrollment preview must finish successfully before Apply")

        prepared = job.prepared
        by_folder = {person["folder"]: person for person in prepared.people}
        edit_by_folder = {item["folder"]: item for item in edits}
        if len(edit_by_folder) != len(edits) or set(edit_by_folder) - set(by_folder):
            raise EnrollmentError("Apply edits contain a duplicate or unknown folder")
        skipped = {folder for folder, edit in edit_by_folder.items() if edit.get("skip")}
        targets = self._resolve_merge_targets(prepared.people, edit_by_folder, skipped)
        self._validate_name_collisions(prepared.people, edit_by_folder, skipped, targets)
        crypto = FaceCrypto(self.config.encryption_key)
        now = _utc_now()
        created_people: set[str] = set()
        stored_images: set[str] = set()
        skipped_images = 0

        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                self._require_enabled_in_transaction(connection)
                candidate_ids = {person["id"] for person in prepared.people}
                for source in prepared.people:
                    folder = source["folder"]
                    if folder in skipped or source["skipped"]:
                        continue
                    if targets[folder] != source["id"]:
                        continue
                    edit = edit_by_folder.get(folder, {})
                    target_id = targets[folder]
                    target_exists = connection.execute(
                        "SELECT id FROM people WHERE id = ?", (target_id,)
                    ).fetchone() is not None
                    source_key = self._source_key(prepared.root_identity, folder)
                    existing_source = connection.execute(
                        "SELECT person_id FROM enrollment_sources WHERE source_key = ?",
                        (source_key,),
                    ).fetchone()
                    if existing_source is not None and existing_source["person_id"] != target_id:
                        raise EnrollmentConflict(
                            "This source folder is already linked to another person; resolve it in People first"
                        )
                    if not target_exists and target_id not in candidate_ids:
                        raise EnrollmentError("Merge target was not found")
                    current = None
                    if target_exists and target_id == source["id"]:
                        current = connection.execute(
                            "SELECT display_name,status,consent_state,consent_at,notice_version,"
                            "consent_basis_note,former_at,employee_id,email FROM people WHERE id=?",
                            (target_id,),
                        ).fetchone()
                    display_name = normalize_name(
                        edit.get("rename_to")
                        or (current["display_name"] if current is not None else source["display_name"])
                    )
                    if not display_name:
                        raise EnrollmentError("A person name cannot be empty")
                    consent_state = edit.get("consent_state") or (
                        current["consent_state"] if current is not None else "unknown"
                    )
                    consent_at = edit.get(
                        "consent_at", current["consent_at"] if current is not None else None
                    )
                    notice_version = edit.get(
                        "notice_version", current["notice_version"] if current is not None else None
                    )
                    consent_basis_note = edit.get(
                        "consent_basis_note",
                        current["consent_basis_note"] if current is not None else None,
                    )
                    if consent_state in {"consented", "lawful_basis"} and not (
                        consent_at and notice_version
                    ):
                        raise EnrollmentError(
                            "Consent or legal-basis state requires a date and notice version"
                        )
                    if consent_state == "lawful_basis" and not consent_basis_note:
                        raise EnrollmentError("A legal-basis note is required")
                    status_value = edit.get("status") or source["status"]
                    if consent_state == "opted_out":
                        status_value = "opted_out"
                    if current is not None and "status" not in edit:
                        status_value = current["status"]
                    if consent_state == "opted_out":
                        status_value = "opted_out"
                    if status_value == "opted_out":
                        consent_state = "opted_out"
                    if not target_exists:
                        former_at = now if status_value == "former" else None
                        connection.execute(
                            "INSERT INTO people(id,display_name,normalized_name,status,source_folder,"
                            "consent_state,consent_at,notice_version,consent_basis_note,former_at,"
                            "opted_out_at,created_at,employee_id,email) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                            (
                                target_id, display_name, display_name.casefold(), status_value,
                                f"{prepared.root_identity}/{folder}", consent_state, consent_at, notice_version,
                                consent_basis_note, former_at,
                                now if status_value == "opted_out" else None, now,
                                edit.get("employee_id", source["employee_id"]),
                                edit.get("email", source["email"]),
                            ),
                        )
                        created_people.add(target_id)
                    elif target_id == source["id"]:
                        if current is None:
                            raise EnrollmentError("Could not verify an existing person record")
                        former_at = (
                            current["former_at"] or now
                            if status_value == "former" else None
                        )
                        connection.execute(
                            "UPDATE people SET display_name=?,normalized_name=?,status=?,consent_state=?,"
                            "consent_at=?,notice_version=?,consent_basis_note=?,former_at=?,employee_id=?,"
                            "email=?,opted_out_at=? WHERE id=?",
                            (
                                display_name, display_name.casefold(), status_value, consent_state,
                                edit.get("consent_at", current["consent_at"]),
                                edit.get("notice_version", current["notice_version"]),
                                consent_basis_note, former_at,
                                edit.get("employee_id", source["employee_id"] or current["employee_id"]),
                                edit.get("email", source["email"] or current["email"]),
                                now if status_value == "opted_out" else None, target_id,
                            ),
                        )
                    if status_value == "opted_out" or consent_state == "opted_out":
                        connection.execute("DELETE FROM detections WHERE person_id = ?", (target_id,))
                        connection.execute(
                            "DELETE FROM enrollment_images WHERE person_id = ?", (target_id,)
                        )
                        connection.execute(
                            "DELETE FROM face_hard_negatives WHERE person_id = ?", (target_id,)
                        )
                        connection.execute(
                            "DELETE FROM enrollment_sources WHERE person_id = ?", (target_id,)
                        )

                for source in prepared.people:
                    folder = source["folder"]
                    if folder in skipped or source["skipped"]:
                        continue
                    edit = edit_by_folder.get(folder, {})
                    target_id = targets[folder]
                    target_exists = connection.execute(
                        "SELECT id FROM people WHERE id = ?", (target_id,)
                    ).fetchone() is not None
                    if not target_exists:
                        raise EnrollmentError("Merge target was not found")
                    existing_source = connection.execute(
                        "SELECT person_id FROM enrollment_sources WHERE source_key = ?",
                        (self._source_key(prepared.root_identity, folder),),
                    ).fetchone()
                    if existing_source is not None and existing_source["person_id"] != target_id:
                        raise EnrollmentConflict(
                            "This source folder is already linked to another person; resolve it in People first"
                        )

                    target_consent = connection.execute(
                        "SELECT status, consent_state FROM people WHERE id = ?", (target_id,)
                    ).fetchone()
                    if (
                        target_consent["status"] != "opted_out"
                        and target_consent["consent_state"] != "opted_out"
                    ):
                        connection.execute(
                            "INSERT OR IGNORE INTO enrollment_sources"
                            "(source_key,person_id,applied_by,source_root_id,relative_path,created_at) "
                            "VALUES(?,?,?,?,?,?)",
                            (
                                self._source_key(prepared.root_identity, folder), target_id,
                                actor_user_id, prepared.root_identity, folder, now,
                            ),
                        )
                    source_consent = (
                        target_consent["consent_state"]
                        if target_id == source["id"]
                        else edit.get("consent_state", "unknown")
                    )
                    may_store = (
                        target_consent["status"] != "opted_out"
                        and target_consent["consent_state"] in {"consented", "lawful_basis"}
                        and source_consent in {"consented", "lawful_basis"}
                        and (edit.get("status") or source["status"]) != "opted_out"
                        and source["status"] != "opted_out"
                    )
                    excluded = set(edit.get("exclude_photos", []))
                    person_photos = [
                        photo for photo in source["photos"]
                        if photo["id"] in prepared.photos
                    ]
                    if excluded - {photo["relative_path"] for photo in person_photos}:
                        raise EnrollmentError("Apply edits exclude a photo outside the selected person folder")
                    for photo_view in person_photos:
                        photo = prepared.photos[photo_view["id"]]
                        if (not may_store or photo.status != "ok"
                                or photo.relative_path in excluded or photo.embedding is None
                                or photo.crop is None):
                            skipped_images += 1
                            continue
                        if not all(math.isfinite(value) for value in photo.embedding):
                            raise EnrollmentError("A face embedding contains invalid values")
                        vector = struct.pack(f"<{len(photo.embedding)}f", *photo.embedding)
                        encrypted_embedding = crypto.encrypt(
                            vector, associated_data=f"embedding:{photo.id}".encode()
                        )
                        encrypted_crop = crypto.encrypt(
                            photo.crop, associated_data=f"crop:{photo.id}".encode()
                        )
                        relative_path = f"{prepared.root_identity}/{photo.relative_path}"
                        connection.execute(
                            "DELETE FROM enrollment_images WHERE person_id = ? AND relative_path = ?",
                            (target_id, relative_path),
                        )
                        connection.execute(
                            "INSERT OR IGNORE INTO enrollment_images"
                            "(id,person_id,relative_path,sha256,quality,embedding,crop,model_id,accepted,reason,created_at) "
                            "VALUES(?,?,?,?,?,?,?,?,1,NULL,?)",
                            (
                                photo.id, target_id, relative_path, photo.sha256,
                                json.dumps(photo.quality, separators=(",", ":"), sort_keys=True),
                                encrypted_embedding, encrypted_crop, self._get_model_id(), now,
                            ),
                        )
                        stored_images.add(photo.id)
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="enrollment.applied",
                    request_id=request_id,
                    details={
                        "job_id": job.id,
                        "people_count": len(set(targets.values())),
                        "images_stored": len(stored_images),
                    },
                )
                connection.commit()
            except (
                sqlite3.Error,
                EnrollmentError,
                EnrollmentConflict,
                EnrollmentUnavailable,
                ValueError,
            ):
                connection.rollback()
                raise

        result = {
            "job_id": job.id,
            "people_created": len(created_people),
            "photos_stored": len(stored_images),
            "photos_skipped": skipped_images,
        }
        job.apply_result = result
        job.state = "applied"
        job.prepared = None
        return result

    @staticmethod
    def _resolve_merge_targets(
        people: list[dict],
        edits: dict[str, dict],
        skipped: set[str],
    ) -> dict[str, str]:
        by_folder = {person["folder"]: person for person in people}
        by_id = {person["id"]: person for person in people}
        result = {}
        for person in people:
            folder = person["folder"]
            if folder in skipped or person["skipped"]:
                continue
            merge_into = edits.get(folder, {}).get("merge_into")
            if not merge_into:
                result[folder] = person["id"]
                continue
            target = by_folder.get(merge_into) or by_id.get(merge_into)
            if target is not None:
                if target["folder"] == folder or target["folder"] in skipped or target["skipped"]:
                    raise EnrollmentError("A person cannot be merged into itself or a skipped person")
                if edits.get(target["folder"], {}).get("merge_into"):
                    raise EnrollmentError("Merge targets cannot themselves be merged")
                result[folder] = target["id"]
            else:
                result[folder] = merge_into
        return result

    @staticmethod
    def _validate_name_collisions(
        people: list[dict],
        edits: dict[str, dict],
        skipped: set[str],
        targets: dict[str, str],
    ) -> None:
        groups: dict[str, list[tuple[str, str | None]]] = {}
        for person in people:
            folder = person["folder"]
            if folder in skipped or person["skipped"]:
                continue
            edit = edits.get(folder, {})
            name = normalize_name(edit.get("rename_to") or person["display_name"])
            employee_id = edit.get("employee_id", person["employee_id"])
            groups.setdefault(name.casefold(), []).append(
                (targets[folder], employee_id.strip() if employee_id else None)
            )
        for group in groups.values():
            if len(group) < 2 or len({target for target, _ in group}) == 1:
                continue
            employee_ids = [employee_id.casefold() if employee_id else None
                            for _, employee_id in group]
            if any(employee_id is None for employee_id in employee_ids) \
                    or len(set(employee_ids)) != len(employee_ids):
                raise EnrollmentError(
                    "Resolve repeated names with a unique employee ID, rename, merge, or skip"
                )

    @staticmethod
    def _source_key(root_identity: str, folder: str) -> str:
        return hashlib.sha256(f"{root_identity}/{folder}".encode("utf-8")).hexdigest()

    def _get_model_id(self) -> str:
        return self._adapter.model_id if self._adapter is not None else self.model_id

    def list_people(self) -> list[dict]:
        with connect(self.config) as connection:
            rows = connection.execute(
                "SELECT people.id,people.display_name,people.status,people.employee_id,people.email,"
                "people.consent_state,people.consent_at,people.notice_version,"
                "people.consent_basis_note,people.former_at,people.created_at,"
                "COUNT(enrollment_images.id) AS reference_count "
                "FROM people LEFT JOIN enrollment_images ON enrollment_images.person_id=people.id "
                "GROUP BY people.id ORDER BY people.display_name COLLATE NOCASE"
            ).fetchall()
        return [dict(row) for row in rows]

    def list_search_people(self) -> list[dict]:
        with connect(self.config) as connection:
            rows = connection.execute(
                "SELECT id,display_name FROM people "
                "WHERE status='active' AND consent_state IN ('consented','lawful_basis') "
                "ORDER BY display_name COLLATE NOCASE,id"
            ).fetchall()
        return [dict(row) for row in rows]

    def list_identified_people(self) -> list[dict]:
        with connect(self.config) as connection:
            rows = connection.execute(
                "SELECT p.id, p.display_name AS name, COUNT(DISTINCT d.media_id) AS count "
                "FROM people p "
                "JOIN detections d ON d.person_id = p.id "
                "JOIN media_files m ON m.id = d.media_id "
                "WHERE p.status='active' AND p.consent_state IN ('consented','lawful_basis') "
                "AND d.status IN ('auto','confirmed') AND m.status='done' "
                "GROUP BY p.id, p.display_name "
                "ORDER BY count DESC, p.display_name COLLATE NOCASE, p.id"
            ).fetchall()
        return [dict(row) for row in rows]

    def list_people_directory(self) -> list[dict]:
        with connect(self.config) as connection:
            rows = connection.execute(
                "SELECT p.id, p.display_name, p.employee_id, "
                "COUNT(DISTINCT CASE WHEN m.kind='image' THEN d.media_id END) AS image_count, "
                "COUNT(DISTINCT CASE WHEN m.kind='video' THEN d.media_id END) AS video_count, "
                "EXISTS("
                "  SELECT 1 FROM enrollment_images ei "
                "  WHERE ei.person_id = p.id AND ei.accepted = 1 AND ei.crop IS NOT NULL"
                ") AS has_avatar "
                "FROM people p "
                "LEFT JOIN detections d ON d.person_id = p.id AND d.status IN ('auto','confirmed') "
                "LEFT JOIN media_files m ON m.id = d.media_id AND m.status='done' "
                "WHERE p.status='active' AND p.consent_state IN ('consented','lawful_basis') "
                "GROUP BY p.id, p.display_name, p.employee_id "
                "ORDER BY (image_count + video_count) DESC, p.display_name COLLATE NOCASE, p.id"
            ).fetchall()
        return [
            {
                "id": row["id"],
                "display_name": row["display_name"],
                "employee_id": row["employee_id"],
                "image_count": int(row["image_count"] or 0),
                "video_count": int(row["video_count"] or 0),
                "total_appearances": int(row["image_count"] or 0) + int(row["video_count"] or 0),
                "has_avatar": bool(row["has_avatar"]),
            }
            for row in rows
        ]

    def get_person_avatar(self, person_id: str) -> bytes | None:
        with connect(self.config) as connection:
            row = connection.execute(
                "SELECT ei.id, ei.crop FROM enrollment_images ei "
                "JOIN people p ON p.id = ei.person_id "
                "WHERE ei.person_id = ? AND ei.accepted = 1 AND ei.crop IS NOT NULL "
                "AND p.status='active' AND p.consent_state IN ('consented','lawful_basis') "
                "ORDER BY ei.created_at DESC LIMIT 1",
                (person_id,),
            ).fetchone()
        if row is None:
            return None
        return FaceCrypto(self.config.encryption_key).decrypt(
            row["crop"], associated_data=f"crop:{row['id']}".encode()
        )

    def list_review_queue(self, *, limit: int, offset: int) -> tuple[list[dict], int]:
        with connect(self.config) as connection:
            total = connection.execute(
                "SELECT COUNT(*) FROM review r "
                "JOIN detections d ON d.id=r.detection_id "
                "JOIN media_files m ON m.id=d.media_id "
                "JOIN people p ON p.id=r.proposed_person_id "
                "WHERE r.status='open' AND d.status='review' AND m.status='done' "
                "AND p.status='active' AND p.consent_state IN ('consented','lawful_basis')"
            ).fetchone()[0]
            rows = connection.execute(
                "SELECT d.id AS detection_id,d.bbox,d.frame_ms,m.root_id,m.relative_path,"
                "m.size,m.mtime_ns,m.kind,p.id AS person_id,p.display_name "
                "FROM review r "
                "JOIN detections d ON d.id=r.detection_id "
                "JOIN media_files m ON m.id=d.media_id "
                "JOIN people p ON p.id=r.proposed_person_id "
                "WHERE r.status='open' AND d.status='review' AND m.status='done' "
                "AND p.status='active' AND p.consent_state IN ('consented','lawful_basis') "
                "ORDER BY ABS(COALESCE(d.match_score,0)-COALESCE(d.runner_up_score,-1)),"
                "d.created_at,d.id LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
        return [dict(row) for row in rows], total

    def review_detection(
        self,
        *,
        detection_id: str,
        action: str,
        person_id: str | None,
        reason: str,
        actor_user_id: str,
        request_id: str | None,
    ) -> dict:
        if not self.is_enabled():
            raise ReviewConflict("Face matching is disabled")
        if action not in {"confirm", "reject", "someone_else"}:
            raise ValueError("Unsupported review action")
        now = _utc_now()
        crypto = FaceCrypto(self.config.encryption_key)
        reference_added = False
        reference_reason = "no_embedding"
        hard_negative_stored = False
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                self._require_enabled_in_transaction(connection)
                row = connection.execute(
                    "SELECT d.id,d.person_id,d.embedding,d.model_id,d.status,d.quality,"
                    "r.status AS review_status,r.proposed_person_id "
                    "FROM detections d JOIN review r ON r.detection_id=d.id "
                    "WHERE d.id=?",
                    (detection_id,),
                ).fetchone()
                if row is None:
                    raise KeyError("Review detection was not found")
                if row["status"] != "review" or row["review_status"] != "open":
                    raise ReviewConflict("This detection has already been reviewed")
                proposed_person_id = row["proposed_person_id"]
                target_person_id = proposed_person_id
                if action == "someone_else":
                    if not person_id or person_id == proposed_person_id:
                        raise ValueError("Choose a different person for a someone-else decision")
                    target = connection.execute(
                        "SELECT id FROM people WHERE id=? AND status='active' "
                        "AND consent_state IN ('consented','lawful_basis')",
                        (person_id,),
                    ).fetchone()
                    if target is None:
                        raise ValueError("The selected person is unavailable")
                    target_person_id = person_id

                plaintext = None
                if row["embedding"] is not None:
                    plaintext = crypto.decrypt(
                        row["embedding"],
                        associated_data=f"detection:{detection_id}".encode(),
                    )
                    if len(plaintext) % 4:
                        raise FaceCryptoError("Stored detection embedding has an invalid shape")
                    vector = struct.unpack(f"<{len(plaintext) // 4}f", plaintext)
                    if not all(math.isfinite(value) for value in vector):
                        raise FaceCryptoError("Stored detection embedding contains invalid values")

                if action in {"reject", "someone_else"} and plaintext is not None:
                    negative_id = uuid.uuid4().hex
                    encrypted = crypto.encrypt(
                        plaintext,
                        associated_data=f"hard-negative:{negative_id}".encode(),
                    )
                    connection.execute(
                        "INSERT INTO face_hard_negatives"
                        "(id,person_id,detection_id,embedding,model_id,created_by,created_at) "
                        "VALUES(?,?,?,?,?,?,?)",
                        (
                            negative_id, proposed_person_id, detection_id,
                            encrypted, row["model_id"], actor_user_id, now,
                        ),
                    )
                    excess = connection.execute(
                        "SELECT id FROM face_hard_negatives WHERE person_id=? AND id<>? "
                        "ORDER BY created_at DESC,id DESC LIMIT -1 OFFSET 99",
                        (proposed_person_id, negative_id),
                    ).fetchall()
                    if excess:
                        connection.executemany(
                            "DELETE FROM face_hard_negatives WHERE id=?",
                            [(item["id"],) for item in excess],
                        )
                    hard_negative_stored = True

                if action == "confirm" and plaintext is not None:
                    reference_added, reference_reason = self._add_confirmed_reference(
                        connection,
                        detection_id=detection_id,
                        person_id=target_person_id,
                        model_id=row["model_id"],
                        plaintext=plaintext,
                        vector=tuple(vector),
                        quality=row["quality"],
                        crypto=crypto,
                        created_at=now,
                    )

                detection_status = "rejected" if action == "reject" else "confirmed"
                review_status = (
                    "someone_else"
                    if action == "someone_else"
                    else "confirmed" if action == "confirm" else "rejected"
                )
                connection.execute(
                    "UPDATE detections SET person_id=?,status=?,reviewed_by=?,embedding=NULL WHERE id=?",
                    (
                        proposed_person_id if action == "reject" else target_person_id,
                        detection_status,
                        actor_user_id,
                        detection_id,
                    ),
                )
                connection.execute(
                    "UPDATE review SET status=?,reason=?,reviewed_by=?,reviewed_at=?,updated_at=? "
                    "WHERE detection_id=?",
                    (review_status, reason, actor_user_id, now, now, detection_id),
                )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action=f"face_detection.{review_status}",
                    request_id=request_id,
                    target_person_id=target_person_id,
                    details={
                        "detection_id": detection_id,
                        "reference_added": reference_added,
                        "hard_negative_stored": hard_negative_stored,
                    },
                )
                connection.commit()
            except (
                KeyError,
                ValueError,
                ReviewConflict,
                EnrollmentUnavailable,
                sqlite3.Error,
                FaceCryptoError,
            ):
                connection.rollback()
                raise
        return {
            "detection_id": detection_id,
            "status": detection_status,
            "reference_added": reference_added,
            "reference_reason": reference_reason,
            "hard_negative_stored": hard_negative_stored,
        }

    def _add_confirmed_reference(
        self,
        connection: sqlite3.Connection,
        *,
        detection_id: str,
        person_id: str,
        model_id: str,
        plaintext: bytes,
        vector: tuple[float, ...],
        quality: str,
        crypto: FaceCrypto,
        created_at: str,
    ) -> tuple[bool, str]:
        person = connection.execute(
            "SELECT id FROM people WHERE id=? AND status='active' "
            "AND consent_state IN ('consented','lawful_basis')",
            (person_id,),
        ).fetchone()
        if person is None:
            return False, "person_unavailable"
        rows = connection.execute(
            "SELECT id,embedding,quality FROM enrollment_images WHERE person_id=? AND accepted=1 "
            "AND embedding IS NOT NULL AND model_id=? ORDER BY created_at,id",
            (person_id, model_id),
        ).fetchall()
        if len(rows) >= 15:
            return False, "reference_cap_reached"
        if not rows:
            return False, "no_existing_references"
        try:
            detection_quality = json.loads(quality)
        except (TypeError, json.JSONDecodeError):
            return False, "quality_metadata_unavailable"
        if not isinstance(detection_quality, dict):
            return False, "quality_metadata_unavailable"
        similarities = []
        pose_or_lighting_varies = False
        for existing in rows:
            raw = crypto.decrypt(
                existing["embedding"],
                associated_data=f"embedding:{existing['id']}".encode(),
            )
            if len(raw) != len(plaintext):
                raise FaceCryptoError("Enrollment reference has an invalid embedding shape")
            existing_vector = struct.unpack(f"<{len(raw) // 4}f", raw)
            if not all(math.isfinite(value) for value in existing_vector):
                raise FaceCryptoError("Enrollment reference contains invalid values")
            similarities.append(_cosine(vector, tuple(existing_vector)))
            try:
                existing_quality = json.loads(existing["quality"])
            except (TypeError, json.JSONDecodeError):
                existing_quality = {}
            if not isinstance(existing_quality, dict):
                existing_quality = {}
            candidate_pose = detection_quality.get("pose_estimate")
            reference_pose = existing_quality.get("pose_estimate")
            if (
                candidate_pose in {"frontal", "profile"}
                and reference_pose in {"frontal", "profile"}
                and candidate_pose != reference_pose
            ):
                pose_or_lighting_varies = True
            for field in ("lighting_mean", "lighting_std"):
                candidate_value = detection_quality.get(field)
                reference_value = existing_quality.get(field)
                if (
                    isinstance(candidate_value, (int, float))
                    and math.isfinite(candidate_value)
                    and isinstance(reference_value, (int, float))
                    and math.isfinite(reference_value)
                    and abs(candidate_value - reference_value) >= 0.12
                ):
                    pose_or_lighting_varies = True
        if max(similarities) >= 0.92:
            return False, "not_visually_diverse"
        if not pose_or_lighting_varies:
            return False, "not_pose_or_lighting_diverse"
        reference_id = uuid.uuid4().hex
        encrypted = crypto.encrypt(
            plaintext, associated_data=f"embedding:{reference_id}".encode()
        )
        connection.execute(
            "INSERT INTO enrollment_images"
            "(id,person_id,relative_path,sha256,quality,embedding,crop,model_id,"
            "accepted,reason,created_at,source_detection_id) "
            "VALUES(?,?,?,?,?,?,NULL,?,1,'human-confirmed detection',?,?)",
            (
                reference_id,
                person_id,
                f"confirmed-detection/{detection_id}",
                hashlib.sha256(f"confirmed-detection:{detection_id}".encode()).hexdigest(),
                json.dumps(
                    {**detection_quality, "source": "human-confirmed"},
                    separators=(",", ":"),
                    sort_keys=True,
                ),
                encrypted,
                model_id,
                created_at,
                detection_id,
            ),
        )
        return True, "added"

    def get_calibration(self) -> dict:
        current_pipeline = f"{_PIPELINE_VERSION}:{self._get_model_id()}"
        with connect(self.config) as connection:
            row = connection.execute(
                "SELECT value FROM pipeline_meta WHERE key='face_calibration'"
            ).fetchone()
        calibration = None
        if row is not None:
            try:
                parsed = json.loads(row["value"])
                calibration = parsed if isinstance(parsed, dict) else None
            except (TypeError, json.JSONDecodeError):
                calibration = None
        valid = bool(
            calibration
            and calibration.get("valid") is True
            and calibration.get("model_id") == self._get_model_id()
            and calibration.get("pipeline_version") == current_pipeline
        )
        sample_ok = bool(
            calibration
            and calibration.get("validation_count", 0) >= MIN_CALIBRATION_LABELS
            and calibration.get("positives", 0) >= MIN_CLASS_LABELS
            and calibration.get("negatives", 0) >= MIN_CLASS_LABELS
        )
        thresholds = calibration.get("thresholds") if calibration else None
        global_thresholds = thresholds.get("global") if isinstance(thresholds, dict) else None
        global_auto = (
            global_thresholds.get("auto_accept")
            if isinstance(global_thresholds, dict) else None
        )
        threshold_ok = (
            isinstance(global_auto, (int, float))
            and math.isfinite(global_auto)
            and -1 <= global_auto <= 1
        )
        can_enable = valid and sample_ok and threshold_ok
        if calibration is not None and not can_enable:
            calibration = {**calibration, "auto_accept_enabled": False}
        return {
            "calibration": calibration,
            "valid_for_current_pipeline": valid,
            "can_enable_auto_accept": can_enable,
        }

    def run_calibration(
        self,
        *,
        target_false_match_rate: float,
        actor_user_id: str,
        request_id: str | None,
    ) -> dict:
        model_id = self._get_model_id()
        pipeline_version = f"{_PIPELINE_VERSION}:{model_id}"
        with connect(self.config) as connection:
            rows = connection.execute(
                "SELECT r.proposed_person_id,d.match_score,r.status,d.person_id,m.kind,"
                "p.display_name FROM review r "
                "JOIN detections d ON d.id=r.detection_id "
                "JOIN media_files m ON m.id=d.media_id "
                "JOIN people p ON p.id=r.proposed_person_id "
                "WHERE r.status IN ('confirmed','rejected','someone_else') "
                "AND d.model_id=? AND m.pipeline_version=? "
                "AND p.status='active' AND p.consent_state IN ('consented','lawful_basis') "
                "AND d.match_score IS NOT NULL ORDER BY r.reviewed_at,d.id",
                (model_id, pipeline_version),
            ).fetchall()
        samples = []
        for row in rows:
            if row["status"] == "confirmed" and row["person_id"] == row["proposed_person_id"]:
                positive = True
            else:
                positive = False
            score = float(row["match_score"])
            if math.isfinite(score) and -1 <= score <= 1:
                samples.append({
                    "person_id": row["proposed_person_id"],
                    "person_name": row["display_name"],
                    "kind": row["kind"],
                    "score": score,
                    "positive": positive,
                })
        pairs = [(sample["score"], sample["positive"]) for sample in samples]
        try:
            global_auto = choose_threshold(pairs, target_false_match_rate)
        except CalibrationInsufficientData as exc:
            with connect(self.config) as connection:
                connection.execute("BEGIN IMMEDIATE")
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="face_calibration.failed",
                    request_id=request_id,
                    details={
                        "validation_count": exc.total,
                        "positives": exc.positives,
                        "negatives": exc.negatives,
                    },
                )
                connection.commit()
            raise

        by_person_samples: dict[str, list[dict]] = {}
        by_group_samples: dict[str, list[dict]] = {}
        person_names: dict[str, str] = {}
        for sample in samples:
            by_person_samples.setdefault(sample["person_id"], []).append(sample)
            by_group_samples.setdefault(sample["kind"], []).append(sample)
            person_names[sample["person_id"]] = sample["person_name"]

        thresholds_by_person = {}
        for person_id, person_samples in by_person_samples.items():
            person_pairs = [(item["score"], item["positive"]) for item in person_samples]
            positive_scores = [score for score, positive in person_pairs if positive]
            negative_count = len(person_pairs) - len(positive_scores)
            auto_threshold = global_auto
            if len(positive_scores) >= MIN_CLASS_LABELS and negative_count >= MIN_CLASS_LABELS:
                try:
                    auto_threshold = choose_threshold(person_pairs, target_false_match_rate)
                except CalibrationInsufficientData:
                    auto_threshold = global_auto
            review_threshold = (
                min(self.config.same_person_min_similarity, min(positive_scores))
                if positive_scores else self.config.same_person_min_similarity
            )
            thresholds_by_person[person_id] = {
                "review": review_threshold,
                "auto_accept": max(review_threshold, auto_threshold),
            }

        # A single group threshold avoids allowing one high-threshold person to hide
        # false matches from another person in image/video aggregate metrics.
        by_group = [
            {
                "group": kind,
                **classification_metrics(
                    [(item["score"], item["positive"]) for item in grouped],
                    global_auto,
                ),
            }
            for kind, grouped in sorted(by_group_samples.items())
        ]
        by_person = []
        for person_id, grouped in sorted(by_person_samples.items()):
            threshold = thresholds_by_person.get(person_id, {}).get(
                "auto_accept", global_auto
            )
            by_person.append({
                "person_id": person_id,
                "display_name": person_names[person_id],
                **classification_metrics(
                    [(item["score"], item["positive"]) for item in grouped],
                    threshold,
                ),
            })
        overall = classification_metrics(pairs, global_auto)
        calibration = {
            "valid": True,
            "model_id": model_id,
            "pipeline_version": pipeline_version,
            "target_false_match_rate": target_false_match_rate,
            "validation_count": len(samples),
            "positives": sum(1 for item in samples if item["positive"]),
            "negatives": sum(1 for item in samples if not item["positive"]),
            "auto_accept_enabled": False,
            "thresholds": {
                "global": {
                    "review": self.config.same_person_min_similarity,
                    "auto_accept": global_auto,
                },
                "by_person": thresholds_by_person,
            },
            "metrics": {
                "overall": overall,
                "by_person": by_person,
                "by_group": by_group,
            },
            "calibrated_at": _utc_now(),
        }
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                self._require_enabled_in_transaction(connection)
                connection.execute(
                    "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('face_calibration',?,?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    (json.dumps(calibration, separators=(",", ":"), sort_keys=True), _utc_now()),
                )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="face_calibration.completed",
                    request_id=request_id,
                    details={
                        "validation_count": len(samples),
                        "positives": calibration["positives"],
                        "negatives": calibration["negatives"],
                        "target_false_match_rate": target_false_match_rate,
                        "auto_accept_enabled": False,
                    },
                )
                connection.commit()
            except (EnrollmentUnavailable, sqlite3.Error):
                connection.rollback()
                raise
        return calibration

    def set_auto_accept(
        self,
        *,
        enabled: bool,
        actor_user_id: str,
        request_id: str | None,
    ) -> dict:
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                self._require_enabled_in_transaction(connection)
                row = connection.execute(
                    "SELECT value FROM pipeline_meta WHERE key='face_calibration'"
                ).fetchone()
                if row is None:
                    raise CalibrationConflict("Run calibration before enabling auto-accept")
                try:
                    calibration = json.loads(row["value"])
                except (TypeError, json.JSONDecodeError) as exc:
                    raise CalibrationConflict("Calibration data is invalid") from exc
                if not isinstance(calibration, dict):
                    raise CalibrationConflict("Calibration data is invalid")
                current = (
                    calibration.get("valid") is True
                    and calibration.get("model_id") == self._get_model_id()
                    and calibration.get("pipeline_version")
                    == f"{_PIPELINE_VERSION}:{self._get_model_id()}"
                    and calibration.get("validation_count", 0) >= MIN_CALIBRATION_LABELS
                    and calibration.get("positives", 0) >= MIN_CLASS_LABELS
                    and calibration.get("negatives", 0) >= MIN_CLASS_LABELS
                )
                thresholds = calibration.get("thresholds")
                global_thresholds = thresholds.get("global") if isinstance(thresholds, dict) else None
                global_auto = (
                    global_thresholds.get("auto_accept")
                    if isinstance(global_thresholds, dict) else None
                )
                current = current and (
                    isinstance(global_auto, (int, float))
                    and math.isfinite(global_auto)
                    and -1 <= global_auto <= 1
                )
                if enabled and not current:
                    raise CalibrationConflict(
                        "Current-pipeline calibration with enough labels is required"
                    )
                calibration["auto_accept_enabled"] = enabled
                connection.execute(
                    "UPDATE pipeline_meta SET value=?,updated_at=? WHERE key='face_calibration'",
                    (json.dumps(calibration, separators=(",", ":"), sort_keys=True), _utc_now()),
                )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="face_calibration.auto_accept_changed",
                    request_id=request_id,
                    details={"enabled": enabled},
                )
                connection.commit()
            except (CalibrationConflict, EnrollmentUnavailable, sqlite3.Error):
                connection.rollback()
                raise
        return self.get_calibration()

    def get_notice(self) -> str:
        with connect(self.config) as connection:
            row = connection.execute(
                "SELECT value FROM pipeline_meta WHERE key='employee_notice'"
            ).fetchone()
        return row["value"] if row is not None else ""

    def set_notice(
        self,
        *,
        text: str,
        actor_user_id: str,
        request_id: str | None,
    ) -> str:
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                connection.execute(
                    "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('employee_notice',?,?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    (text.strip(), _utc_now()),
                )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="people.notice.updated",
                    request_id=request_id,
                    details={"length": len(text.strip())},
                )
                connection.commit()
            except sqlite3.Error:
                connection.rollback()
                raise
        return text.strip()

    def update_person(
        self,
        *,
        person_id: str,
        actor_user_id: str,
        request_id: str | None,
        changes: dict,
    ) -> dict:
        if not self.is_enabled():
            raise EnrollmentError("Face management is disabled")
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                person = connection.execute(
                    "SELECT id,display_name,status,consent_state,consent_at,notice_version,"
                    "consent_basis_note "
                    "FROM people WHERE id = ?",
                    (person_id,),
                ).fetchone()
                if person is None:
                    raise KeyError("Person was not found")
                updates = {}
                if "display_name" in changes:
                    display_name = normalize_name(changes["display_name"])
                    if not display_name:
                        raise EnrollmentError("A person name cannot be empty")
                    updates["display_name"] = display_name
                    updates["normalized_name"] = display_name.casefold()
                for key in (
                    "employee_id", "email", "status", "consent_state", "consent_at",
                    "notice_version", "consent_basis_note",
                ):
                    if key in changes:
                        updates[key] = changes[key]
                effective_consent_state = updates.get("consent_state", person["consent_state"])
                effective_basis_note = updates.get(
                    "consent_basis_note", person["consent_basis_note"]
                )
                effective_consent_at = updates.get("consent_at", person["consent_at"])
                effective_notice_version = updates.get(
                    "notice_version", person["notice_version"]
                )
                if (
                    effective_consent_state == "lawful_basis"
                    and not effective_basis_note
                    and ("consent_state" in updates or "consent_basis_note" in updates)
                ):
                    raise EnrollmentError("A legal-basis note is required")
                if (
                    effective_consent_state in {"consented", "lawful_basis"}
                    and ("consent_state" in updates or "consent_at" in updates or "notice_version" in updates)
                    and not (effective_consent_at and effective_notice_version)
                ):
                    raise EnrollmentError(
                        "Consent or legal-basis state requires a date and notice version"
                    )
                if updates.get("status") == "former" and person["status"] != "former":
                    updates["former_at"] = _utc_now()
                elif updates.get("status") == "active":
                    updates["former_at"] = None
                if updates:
                    assignments = ",".join(f"{key}=?" for key in updates)
                    connection.execute(
                        f"UPDATE people SET {assignments} WHERE id = ?",
                        (*updates.values(), person_id),
                    )
                opted_out = updates.get("status") == "opted_out" or updates.get("consent_state") == "opted_out"
                if opted_out:
                    connection.execute(
                        "UPDATE people SET status='opted_out',consent_state='opted_out',opted_out_at=? "
                        "WHERE id=?", (_utc_now(), person_id),
                    )
                    connection.execute("DELETE FROM detections WHERE person_id = ?", (person_id,))
                    connection.execute("DELETE FROM enrollment_images WHERE person_id = ?", (person_id,))
                    connection.execute(
                        "DELETE FROM face_hard_negatives WHERE person_id = ?", (person_id,)
                    )
                    connection.execute(
                        "DELETE FROM enrollment_sources WHERE person_id = ?", (person_id,)
                    )
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="person.updated",
                    request_id=request_id,
                    target_person_id=person_id,
                    details={"fields": sorted(updates), "biometric_purge": opted_out},
                )
                connection.commit()
            except (KeyError, sqlite3.Error, EnrollmentError, ValueError):
                connection.rollback()
                raise
        return next((person for person in self.list_people() if person["id"] == person_id), {})

    def delete_person(
        self,
        *,
        person_id: str,
        confirmation: str,
        actor_user_id: str,
        request_id: str | None,
    ) -> None:
        if not self.is_enabled():
            raise EnrollmentError("Face management is disabled")
        with connect(self.config) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                person = connection.execute(
                    "SELECT display_name FROM people WHERE id = ?", (person_id,)
                ).fetchone()
                if person is None:
                    raise KeyError("Person was not found")
                if confirmation != f"DELETE {person['display_name']}":
                    raise EnrollmentError("Typed confirmation did not match the person's displayed name")
                connection.execute("DELETE FROM people WHERE id = ?", (person_id,))
                audit(
                    connection,
                    actor_user_id=actor_user_id,
                    action="person.deleted",
                    request_id=request_id,
                    target_person_id=person_id,
                    details={"biometric_purge": True},
                )
                connection.commit()
            except (KeyError, sqlite3.Error, EnrollmentError, ValueError):
                connection.rollback()
                raise

    def _expire_jobs(self) -> None:
        cutoff = time.monotonic() - 1800
        self._jobs = {
            key: job for key, job in self._jobs.items()
            if job.created_at >= cutoff or job.state in {"queued", "running"}
        }
