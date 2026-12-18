from __future__ import annotations

import hmac
import logging
import sqlite3
from dataclasses import dataclass, field

from fastapi import Depends, HTTPException, Request

from app.auth.database import get_db
from app.auth.sessions import SESSION_COOKIE, csrf_token, load_session

logger = logging.getLogger(__name__)


class RequestSecurityError(HTTPException):
    def __init__(self, status_code: int, detail: str, code: str) -> None:
        super().__init__(status_code=status_code, detail=detail)
        self.code = code


@dataclass(frozen=True)
class AuthenticatedSession:
    user_id: str
    session_id: str
    role: str
    email: str
    display_name: str
    csrf: str
    must_change_password: bool
    session_secret: str = field(default="", repr=False)


def active_session(request: Request, connection: sqlite3.Connection = Depends(get_db)) -> AuthenticatedSession:
    return session_from_connection(request, connection)


def session_from_connection(request: Request, connection: sqlite3.Connection) -> AuthenticatedSession:
    loaded = load_session(connection, request.cookies.get(SESSION_COOKIE))
    if loaded is None:
        raise HTTPException(status_code=401, detail="Authentication required")
    user, secret = loaded
    session = AuthenticatedSession(
        user_id=user["id"],
        session_id=user["session_id"],
        role=user["role"],
        email=user["email"],
        display_name=user["display_name"],
        csrf=csrf_token(secret),
        must_change_password=bool(user["must_change_password"]),
        session_secret=secret,
    )
    request.state.authenticated_session = session
    return session


def current_session(session: AuthenticatedSession = Depends(active_session)) -> AuthenticatedSession:
    if session.must_change_password:
        raise HTTPException(status_code=403, detail="Password change required")
    return session


def require_roles(*roles: str):
    def check(session: AuthenticatedSession = Depends(current_session)) -> AuthenticatedSession:
        if session.role not in roles:
            raise HTTPException(status_code=403, detail="You are not allowed to perform this operation")
        return session

    return check


def allowed_request_origins(request: Request) -> set[str]:
    settings = request.app.state.settings
    origins: set[str] = set()
    if settings.public_origin:
        origins.add(settings.public_origin.rstrip("/"))
    for item in getattr(settings, "allowed_origins", ()):
        cleaned = item.rstrip("/")
        if cleaned:
            origins.add(cleaned)
    if not origins:
        origins.add(str(request.base_url).rstrip("/"))
    return origins


def require_csrf(
    request: Request,
    session: AuthenticatedSession = Depends(active_session),
) -> None:
    expected_origins = allowed_request_origins(request)
    origin = request.headers.get("origin", "").rstrip("/")
    request_id = getattr(request.state, "request_id", None)
    if not origin or origin not in expected_origins:
        logger.warning(
            "Origin check failed (request_id=%s, origin=%s, expected=%s)",
            request_id,
            origin or "<missing>",
            sorted(expected_origins),
        )
        raise RequestSecurityError(403, "Invalid request origin", "ORIGIN_MISMATCH")
    supplied = request.headers.get("x-csrf-token", "")
    if not supplied or not hmac.compare_digest(supplied, session.csrf):
        logger.warning("CSRF token check failed (request_id=%s)", request_id)
        raise RequestSecurityError(403, "Invalid CSRF token", "CSRF_INVALID")
