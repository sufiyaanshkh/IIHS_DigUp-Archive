from __future__ import annotations

import asyncio
import uuid
import logging
import os
from pathlib import Path
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.responses import JSONResponse
from starlette import status

from app.api.routes.auth import register_oauth, router as auth_router
from app.api.routes.local_auth import router as local_auth_router
from app.api.routes.admin import router as admin_router
from app.api.routes.archive import router as archive_router
from app.auth.authorization import RequestSecurityError
from app.auth.database import database_path, migrate
from app.auth.oidc import OIDCFlowSessionMiddleware
from app.catalog.routes import router as catalog_router
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.engine.supervisor import DigUpAdapter
from app.faces.config import enabled_from_env
from app.indexing.owner import guarded_indexing_enabled
from app.indexing.watcher import FolderWatcher, auto_index_poll_seconds, maybe_start_auto_indexing
from app.settings.routes import router as settings_router
from app.settings.service import SettingsService


class CallbackQueryRedactionFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3:
            request_path = args[2]
            if isinstance(request_path, str) and request_path.startswith("/auth/microsoft/callback"):
                record.args = (*args[:2], "/auth/microsoft/callback", *args[3:])
        return True


def create_app(
    settings: Settings | None = None,
    db_path: str | None = None,
    *,
    engine_settings: EngineSettings | None = None,
    digup: DigUpAdapter | None = None,
    settings_path: str | None = None,
    settings_service: SettingsService | None = None,
    face_adapter=None,
) -> FastAPI:
    config = settings or Settings.from_env()
    config.validate()
    base_engine = engine_settings or EngineSettings.from_env()
    configured_settings_path = settings_path or os.getenv("IIHS_SETTINGS_PATH")
    if configured_settings_path is None and db_path is not None:
        configured_settings_path = str(Path(db_path).with_name("settings.json"))
    archive_settings = settings_service or SettingsService(
        base_engine,
        path=Path(configured_settings_path) if configured_settings_path else None,
    )
    archive_engine = digup or DigUpAdapter(
        archive_settings.engine_settings(),
        handle_db_path=database_path(db_path),
    )
    if digup is not None:
        archive_engine.settings = archive_settings.engine_settings()
        archive_engine.search_process.settings = archive_engine.settings
        archive_engine.index_job.settings = archive_engine.settings
        if getattr(archive_engine, "_handles", None) is not None and archive_engine._handles.db_path is None:
            archive_engine._handles.close()
            from app.engine.handles import MediaHandleStore
            archive_engine._handles = MediaHandleStore(database_path(db_path))
    face_service = None
    if enabled_from_env():
        from app.faces.config import FacesConfig
        from app.faces.routes import create_router as create_faces_router
        from app.faces.service import FaceService

        face_service = FaceService(
            FacesConfig.from_env(),
            settings_service=archive_settings,
            adapter=face_adapter,
            index_job=archive_engine.index_job,
        )
        # Automatically trigger incremental face recognition after guarded indexing finishes.
        original_after_sync = archive_engine.index_job.after_sync

        async def _after_sync_with_faces() -> None:
            if original_after_sync is not None:
                await original_after_sync()
            try:
                if face_service is not None and face_service.is_enabled():
                    await face_service.start_scan(rescan_all=False)
            except Exception:
                logging.getLogger(__name__).debug("Post-index auto face scan skipped", exc_info=True)

        archive_engine.index_job.after_sync = _after_sync_with_faces

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        purge_task: asyncio.Task[None] | None = None
        watcher_task: asyncio.Task[None] | None = None

        async def _purge_handles_loop() -> None:
            while True:
                try:
                    await asyncio.sleep(300)
                    await asyncio.to_thread(archive_engine.purge_expired_handles)
                except asyncio.CancelledError:
                    return
                except Exception:
                    logging.getLogger(__name__).exception("Periodic media handle purge failed")

        async def _on_roots_reconnected() -> None:
            if face_service is None or not face_service.is_enabled():
                return
            try:
                await face_service.start_scan(rescan_all=False)
            except Exception:
                logging.getLogger(__name__).debug("Reconnect auto face scan skipped", exc_info=True)

        async def _folder_watcher_loop(interval: int) -> None:
            from app.faces.enrollment_watcher import EnrollmentWatcher

            watcher = FolderWatcher(
                lambda: archive_settings.engine_settings(),
                lambda: maybe_start_auto_indexing(archive_engine),
                on_roots_reconnected=_on_roots_reconnected,
            )
            enroll_watcher = (
                EnrollmentWatcher(
                    face_service.get_watched_enrollment_root,
                    lambda _changed: face_service.auto_enroll_watched_changes(),
                )
                if face_service is not None
                else None
            )
            while True:
                try:
                    await watcher.poll_once()
                    if enroll_watcher is not None and face_service is not None and face_service.is_enabled():
                        await enroll_watcher.poll_once()
                    await asyncio.sleep(interval)
                except asyncio.CancelledError:
                    return
                except Exception:
                    logging.getLogger(__name__).exception("Folder watcher poll failed")
                    await asyncio.sleep(interval)

        try:
            migrate(db_path)
            if hasattr(archive_engine, "purge_expired_handles"):
                await asyncio.to_thread(archive_engine.purge_expired_handles)
                purge_task = asyncio.create_task(_purge_handles_loop())
            poll_seconds = auto_index_poll_seconds()
            if (guarded_indexing_enabled() or face_service is not None) and poll_seconds > 0:
                watcher_task = asyncio.create_task(_folder_watcher_loop(poll_seconds))
            if face_service is not None:
                face_service.initialize()
                face_service.start_resume_in_background()
                face_service.start_retention_purge_in_background()
            yield
        finally:
            for bg_task in (purge_task, watcher_task):
                if bg_task is not None and not bg_task.done():
                    bg_task.cancel()
                    await asyncio.gather(bg_task, return_exceptions=True)
            if face_service is not None:
                await face_service.close()
            await archive_engine.close()

    is_production = config.environment == "production"
    application = FastAPI(
        title="IIHS Media Archive API",
        lifespan=lifespan,
        docs_url=None if is_production else "/docs",
        redoc_url=None if is_production else "/redoc",
        openapi_url=None if is_production else "/openapi.json",
    )
    access_logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, CallbackQueryRedactionFilter) for f in access_logger.filters):
        access_logger.addFilter(CallbackQueryRedactionFilter())
    application.state.settings = config
    application.state.db_path = db_path
    application.state.oauth = None
    application.state.digup = archive_engine
    application.state.settings_service = archive_settings
    application.state.faces = face_service
    register_oauth(application, config)
    application.include_router(auth_router)
    application.include_router(local_auth_router)
    application.include_router(admin_router)
    application.include_router(archive_router)
    application.include_router(catalog_router)
    application.include_router(settings_router)
    if face_service is not None:
        application.include_router(create_faces_router(face_service))

    @application.get("/healthz")
    async def healthz() -> JSONResponse:
        return JSONResponse({"status": "ok"})

    @application.exception_handler(RequestSecurityError)
    async def request_security_error(_request: Request, exc: RequestSecurityError):
        return JSONResponse({"detail": exc.detail, "code": exc.code}, status_code=exc.status_code)

    @application.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        if request.url.path.startswith("/auth/local/") or request.url.path.startswith("/api/admin/users"):
            return JSONResponse({"detail": "Invalid request"}, status_code=422)
        return await request_validation_exception_handler(request, exc)

    application.add_middleware(OIDCFlowSessionMiddleware, settings=config, db_path=db_path)

    @application.middleware("http")
    async def request_id(request: Request, call_next):
        request_id_value = str(uuid.uuid4())
        request.state.request_id = request_id_value
        try:
            response = await call_next(request)
        except Exception:
            logging.getLogger(__name__).exception("Unhandled request error (request_id=%s)", request_id_value)
            response = JSONResponse(
                {"detail": "Internal server error"},
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        response.headers["X-Request-ID"] = request_id_value
        if request.url.path == "/api/admin" or request.url.path.startswith("/api/admin/"):
            response.headers.setdefault("Cache-Control", "private, no-store")
        return response

    return application


app = create_app()
