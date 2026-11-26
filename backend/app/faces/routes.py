from __future__ import annotations

from fastapi import APIRouter, Depends

from app.auth.authorization import AuthenticatedSession, require_roles
from app.faces.service import FaceService


def create_router(service: FaceService) -> APIRouter:
    router = APIRouter(prefix="/api/faces", tags=["faces"])

    @router.get("/status")
    def status(
        _actor: AuthenticatedSession = Depends(
            require_roles("SUPER_ADMIN", "ADMIN", "REVIEWER")
        ),
    ) -> dict:
        return service.status()

    return router
