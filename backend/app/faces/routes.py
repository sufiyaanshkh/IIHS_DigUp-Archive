from __future__ import annotations

import asyncio
import json
import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app.auth.authorization import AuthenticatedSession, require_csrf, require_roles
from app.faces.crypto import FaceCryptoError
from app.faces.db import audit, connect
from app.faces.calibration import CalibrationInsufficientData
from app.faces.enrollment import EnrollmentError
from app.faces.schemas import (
    AutoAcceptRequest,
    CalibrationRequest,
    EnrollmentApplyRequest,
    EnrollmentPreviewRequest,
    MediaScanRequest,
    NoticeUpdateRequest,
    PersonDeleteRequest,
    PersonUpdateRequest,
    ReviewDecisionRequest,
)
from app.faces.service import (
    CalibrationConflict,
    EnrollmentConflict,
    EnrollmentUnavailable,
    FaceService,
    ReviewConflict,
    ScanConflict,
    ScanUnavailable,
)
from app.faces.scanner import ScanSafetyError
from app.faces.search import attach_current_index_paths
from app.settings.browser import DirectoryUnavailable


_ADMIN = ("SUPER_ADMIN", "ADMIN")


def create_router(service: FaceService) -> APIRouter:
    router = APIRouter(prefix="/api/faces", tags=["faces"])

    def record_read(
        request: Request,
        actor: AuthenticatedSession,
        action: str,
        *,
        details: dict | None = None,
    ) -> None:
        with connect(service.config) as connection:
            connection.execute("BEGIN")
            try:
                audit(
                    connection,
                    actor_user_id=actor.user_id,
                    action=action,
                    request_id=getattr(request.state, "request_id", None),
                    details=details,
                )
                connection.commit()
            except sqlite3.Error:
                connection.rollback()
                raise

    @router.get("/status")
    def status(
        request: Request,
        actor: AuthenticatedSession = Depends(
            require_roles("SUPER_ADMIN", "ADMIN", "REVIEWER")
        ),
    ) -> dict:
        record_read(request, actor, "faces.status.viewed")
        return service.status()

    @router.get("/search-people")
    def search_people(
        request: Request,
        actor: AuthenticatedSession = Depends(
            require_roles("SUPER_ADMIN", "ADMIN", "REVIEWER")
        ),
    ) -> dict:
        record_read(request, actor, "people.search_options.viewed")
        return {"people": service.list_search_people()}

    @router.get("/scan")
    def media_scan_status(
        actor: AuthenticatedSession = Depends(
            require_roles("SUPER_ADMIN", "ADMIN", "REVIEWER")
        ),
    ) -> dict:
        return service.scan_status()

    @router.get("/review")
    def review_queue(
        request: Request,
        limit: int = 25,
        offset: int = 0,
        actor: AuthenticatedSession = Depends(
            require_roles("SUPER_ADMIN", "ADMIN", "REVIEWER")
        ),
    ) -> dict:
        if not 1 <= limit <= 50 or offset < 0:
            raise HTTPException(status_code=422, detail="Invalid review page")
        record_read(request, actor, "face_review.queue_viewed")
        appearances, total = service.list_review_queue(limit=limit, offset=offset)
        adapter = request.app.state.digup
        try:
            current = attach_current_index_paths(adapter.settings, appearances)
        except (ScanSafetyError, sqlite3.Error) as exc:
            raise HTTPException(
                status_code=503,
                detail="Review media could not be verified against the current archive",
            ) from exc
        detections = []
        for appearance in current:
            try:
                bbox = json.loads(appearance["bbox"])
            except (TypeError, json.JSONDecodeError):
                continue
            if (
                not isinstance(bbox, list)
                or len(bbox) != 4
                or any(not isinstance(value, (int, float)) for value in bbox)
                or any(not 0 <= value <= 1 for value in bbox)
            ):
                continue
            frame_ms = appearance["frame_ms"]
            hit = adapter._register_hit(
                {
                    "path": str(appearance["path"]),
                    "kind": appearance["kind"],
                    "segment": "visual" if appearance["kind"] == "video" else "name",
                    "loc": frame_ms / 1000 if frame_ms is not None else 0,
                    "score": 0.0,
                    "info": {},
                    "modified": appearance["mtime_ns"] / 1_000_000_000,
                    "size": appearance["size"],
                },
                actor.session_id,
            )
            if hit is None:
                continue
            detections.append({
                "detection_id": appearance["detection_id"],
                "media_id": hit["id"],
                "name": hit["name"],
                "kind": hit["engine_kind"],
                "preview_url": hit["preview_url"],
                "frame_ms": frame_ms,
                "bbox": bbox,
                "person_id": appearance["person_id"],
                "person_name": appearance["display_name"],
            })
        return {"detections": detections, "total": total, "limit": limit, "offset": offset}

    @router.post("/review/{detection_id}")
    def decide_review(
        detection_id: str,
        body: ReviewDecisionRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(
            require_roles("SUPER_ADMIN", "ADMIN", "REVIEWER")
        ),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        try:
            return service.review_detection(
                detection_id=detection_id,
                action=body.action,
                person_id=body.person_id,
                reason=body.reason,
                actor_user_id=actor.user_id,
                request_id=getattr(request.state, "request_id", None),
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ReviewConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except FaceCryptoError as exc:
            raise HTTPException(
                status_code=503,
                detail="Stored biometric data could not be safely processed",
            ) from exc

    @router.get("/calibration")
    def read_calibration(
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
    ) -> dict:
        record_read(request, actor, "face_calibration.viewed")
        return service.get_calibration()

    @router.post("/calibration")
    async def run_calibration(
        body: CalibrationRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        try:
            await asyncio.to_thread(
                service.run_calibration,
                target_false_match_rate=body.target_false_match_rate,
                actor_user_id=actor.user_id,
                request_id=getattr(request.state, "request_id", None),
            )
        except CalibrationInsufficientData as exc:
            raise HTTPException(
                status_code=422,
                detail={
                    "message": str(exc),
                    "validation_count": exc.total,
                    "positives": exc.positives,
                    "negatives": exc.negatives,
                },
            ) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return service.get_calibration()

    @router.put("/calibration/auto-accept")
    def set_auto_accept(
        body: AutoAcceptRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        try:
            return service.set_auto_accept(
                enabled=body.enabled,
                actor_user_id=actor.user_id,
                request_id=getattr(request.state, "request_id", None),
            )
        except CalibrationConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/scan", status_code=202)
    async def start_media_scan(
        body: MediaScanRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        record_read(
            request,
            actor,
            "media_scan.requested",
            details={"person_id": body.person_id, "rescan_all": body.rescan_all},
        )
        try:
            return await service.start_scan(
                person_id=body.person_id,
                rescan_all=body.rescan_all,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ScanConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except ScanUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @router.post("/scan/stop")
    async def stop_media_scan(
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        record_read(request, actor, "media_scan.stop_requested")
        try:
            return await service.stop_scan()
        except ScanUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @router.post("/enrollment/preview", status_code=202)
    async def preview_enrollment(
        body: EnrollmentPreviewRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        record_read(request, actor, "enrollment.preview.requested")
        try:
            return await service.start_enrollment(
                root_id=body.root_id,
                relative_path=body.relative_path,
                actor_user_id=actor.user_id,
            )
        except EnrollmentConflict as exc:
            detail = {"detail": str(exc)}
            if exc.directory_ref:
                detail["requires_exclusion"] = True
                detail["directory_ref"] = exc.directory_ref
                detail["action"] = exc.action
            elif exc.action:
                detail["action"] = exc.action
            raise HTTPException(status_code=409, detail=detail) from exc
        except DirectoryUnavailable as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except EnrollmentError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except EnrollmentUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @router.get("/jobs/{job_id}")
    def read_job(
        job_id: str,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
    ) -> dict:
        record_read(request, actor, "enrollment.job.viewed", details={"job_id": job_id})
        job = service.get_job(job_id, actor.user_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Enrollment job was not found")
        return job

    @router.post("/enrollment/apply")
    async def apply_enrollment(
        body: EnrollmentApplyRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        edits = []
        for edit in body.edits:
            values = edit.model_dump(exclude_unset=True)
            if values.get("consent_at") is not None:
                values["consent_at"] = values["consent_at"].isoformat()
            edits.append(values)
        try:
            return await asyncio.to_thread(
                service.apply_enrollment,
                job_id=body.job_id,
                actor_user_id=actor.user_id,
                request_id=getattr(request.state, "request_id", None),
                edits=edits,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except EnrollmentConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except EnrollmentError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except sqlite3.IntegrityError as exc:
            raise HTTPException(
                status_code=409,
                detail="Enrollment conflicts with an existing person identifier",
            ) from exc

    @router.get("/crops/{crop_id}")
    def read_crop(
        crop_id: str,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
    ) -> Response:
        record_read(request, actor, "enrollment.crop.viewed", details={"crop_id": crop_id})
        try:
            crop = service.get_crop(crop_id)
        except FaceCryptoError as exc:
            raise HTTPException(status_code=503, detail="Stored face crop could not be decrypted") from exc
        if crop is None:
            raise HTTPException(status_code=404, detail="Face crop was not found")
        return Response(
            content=crop,
            media_type="image/jpeg",
            headers={
                "Cache-Control": "no-store, private",
                "Pragma": "no-cache",
                "Expires": "0",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.get("/people")
    def list_people(
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
    ) -> dict:
        record_read(request, actor, "people.list.viewed")
        return {"people": service.list_people()}

    @router.get("/notice")
    def read_notice(
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
    ) -> dict:
        record_read(request, actor, "people.notice.viewed")
        return {"text": service.get_notice()}

    @router.put("/notice")
    def update_notice(
        body: NoticeUpdateRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        return {
            "text": service.set_notice(
                text=body.text,
                actor_user_id=actor.user_id,
                request_id=getattr(request.state, "request_id", None),
            )
        }

    @router.patch("/people/{person_id}")
    def update_person(
        person_id: str,
        body: PersonUpdateRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        changes = body.model_dump(exclude_unset=True)
        for field in ("display_name", "status", "consent_state"):
            if changes.get(field) is None:
                changes.pop(field)
        if changes.get("consent_at") is not None:
            changes["consent_at"] = changes["consent_at"].isoformat()
        try:
            return service.update_person(
                person_id=person_id,
                actor_user_id=actor.user_id,
                request_id=getattr(request.state, "request_id", None),
                changes=changes,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except EnrollmentError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail="Person identifier already exists") from exc

    @router.delete("/people/{person_id}")
    def delete_person(
        person_id: str,
        body: PersonDeleteRequest,
        request: Request,
        actor: AuthenticatedSession = Depends(require_roles(*_ADMIN)),
        _csrf: None = Depends(require_csrf),
    ) -> dict:
        try:
            service.delete_person(
                person_id=person_id,
                confirmation=body.confirmation,
                actor_user_id=actor.user_id,
                request_id=getattr(request.state, "request_id", None),
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except EnrollmentError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"deleted": True}

    return router
