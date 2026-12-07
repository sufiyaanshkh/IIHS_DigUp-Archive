from __future__ import annotations

import hmac
import ipaddress
import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app.auth.authorization import (
    AuthenticatedSession, RequestSecurityError, active_session,
    allowed_request_origins, require_csrf,
)
from app.auth.database import get_db
from app.auth.local import (
    check_rate_limit, clear_auth_failures, create_local_user, hash_password,
    normalize_email, rate_limit_retry_after, record_auth_failure, verify_password,
)
from app.auth.sessions import audit, cookie_header, create_session, csrf_token, utc_iso

router = APIRouter(prefix="/auth/local")


class LoginBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(max_length=254)
    password: str = Field(max_length=128)


class RegisterBody(LoginBody):
    display_name: str = Field(min_length=2, max_length=120)


class PasswordBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str = Field(max_length=128)
    new_password: str = Field(max_length=128)


def _origin(request: Request) -> None:
    expected_origins = allowed_request_origins(request)
    origin = request.headers.get("origin", "").rstrip("/")
    if not origin or origin not in expected_origins:
        raise RequestSecurityError(403, "Invalid request origin", "ORIGIN_MISMATCH")


def _client_ip(request: Request) -> str:
    peer = request.client.host if request.client else "unknown"
    try:
        peer_ip = ipaddress.ip_address(peer)
    except ValueError:
        return peer

    networks = tuple(ipaddress.ip_network(value) for value in request.app.state.settings.trusted_proxies)
    if not any(peer_ip in network for network in networks):
        return peer_ip.compressed
    forwarded_headers = request.headers.getlist("x-forwarded-for")
    tokens = [
        token.strip()
        for header_value in forwarded_headers
        for token in header_value.split(",")
        if token.strip()
    ]
    if not tokens:
        return peer_ip.compressed
    last_valid: ipaddress.IPv4Address | ipaddress.IPv6Address | None = None
    for token in reversed(tokens):
        try:
            candidate = ipaddress.ip_address(token)
        except ValueError:
            return peer_ip.compressed
        last_valid = candidate
        if any(candidate in network for network in networks):
            continue
        return candidate.compressed
    return last_valid.compressed if last_valid is not None else peer_ip.compressed


def _limit(db: sqlite3.Connection, request: Request, category: str, identity: str | None = None) -> str:
    client_ip = _client_ip(request)
    retry_after = rate_limit_retry_after(db, category, client_ip, identity)
    if retry_after is not None:
        raise HTTPException(
            status_code=429, detail="Too many attempts; try again later",
            headers={"Retry-After": str(retry_after)},
        )
    return client_ip


def _failure(db: sqlite3.Connection, category: str, client_ip: str, identity: str | None) -> None:
    record_auth_failure(db, category, client_ip, identity)


@router.get("/registration")
def registration_status(request: Request, db: sqlite3.Connection = Depends(get_db)):
    enabled = db.execute("SELECT registration_enabled FROM auth_configuration WHERE id=1").fetchone()[0]
    return {"enabled": bool(enabled and request.app.state.settings.demo_registration_allowed)}


@router.post("/register", status_code=201)
def register(body: RegisterBody, request: Request, db: sqlite3.Connection = Depends(get_db)):
    _origin(request)
    if not request.app.state.settings.demo_registration_allowed:
        raise HTTPException(status_code=403, detail="Registration is not enabled")
    enabled = db.execute("SELECT registration_enabled FROM auth_configuration WHERE id=1").fetchone()[0]
    if not enabled:
        raise HTTPException(status_code=403, detail="Registration is not enabled")
    client_ip = _client_ip(request)
    if not check_rate_limit(db, f"register:ip:{client_ip}", limit=20, window_seconds=900):
        retry_after = rate_limit_retry_after(db, "register", client_ip, limit=20, window_seconds=900) or 900
        raise HTTPException(
            status_code=429, detail="Too many attempts; try again later",
            headers={"Retry-After": str(retry_after)},
        )
    try:
        normalized_email = normalize_email(body.email)
        password_hash = hash_password(body.password)
        db.execute("BEGIN IMMEDIATE")
        enabled = db.execute("SELECT registration_enabled FROM auth_configuration WHERE id=1").fetchone()[0]
        if not enabled or not request.app.state.settings.demo_registration_allowed:
            db.rollback()
            raise HTTPException(status_code=403, detail="Registration is not enabled")
        try:
            create_local_user(db, email=normalized_email, display_name=body.display_name, password_hash=password_hash,
                              role="EMPLOYEE", must_change_password=False, actor=None,
                              request_id=request.state.request_id, pending_approval=True)
            db.commit()
        except sqlite3.IntegrityError:
            db.rollback()
        return {"message": "If eligible, the account request is awaiting administrator review."}
    except ValueError as exc:
        if db.in_transaction:
            db.rollback()
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response, db: sqlite3.Connection = Depends(get_db)):
    _origin(request)
    try:
        email = normalize_email(body.email)
    except ValueError:
        email = ""
    client_ip = _limit(db, request, "login", email or None)
    row = db.execute(
        "SELECT c.user_id,c.password_hash,c.must_change_password,u.status FROM local_credentials c "
        "JOIN users u ON u.id=c.user_id WHERE c.email_normalized=?", (email,),
    ).fetchone()
    valid = verify_password(row["password_hash"] if row else None, body.password)
    if not row or not valid or row["status"] != "ACTIVE":
        _failure(db, "login", client_ip, email or None)
        audit(db, "authentication.failed", "FAILURE", reason="local_sign_in_failed",
              request_id=request.state.request_id)
        raise HTTPException(status_code=401, detail="Invalid email or password")
    try:
        db.execute("BEGIN IMMEDIATE")
        current = db.execute(
            "SELECT c.password_hash,u.status FROM local_credentials c JOIN users u ON u.id=c.user_id "
            "WHERE c.user_id=?", (row["user_id"],),
        ).fetchone()
        if not current or current["status"] != "ACTIVE" or current["password_hash"] != row["password_hash"]:
            db.rollback()
            _failure(db, "login", client_ip, email or None)
            raise HTTPException(status_code=401, detail="Invalid email or password")
        cookie = create_session(db, row["user_id"], request.app.state.settings)
        clear_auth_failures(db, "login", client_ip, email or None, clear_ip=False)
        db.execute("UPDATE users SET last_login_at=? WHERE id=?", (utc_iso(), row["user_id"]))
        audit(db, "authentication.succeeded", "SUCCESS", actor=row["user_id"], target=row["user_id"],
              reason="local_password", request_id=request.state.request_id)
        db.commit()
    except (sqlite3.Error, ValueError):
        db.rollback()
        raise
    response.headers.append("set-cookie", cookie_header(
        cookie, request.app.state.settings, max_age=request.app.state.settings.session_max_age,
    ))
    return {"password_change_required": bool(row["must_change_password"])}


@router.post("/change-password", status_code=204)
def change_password(
    body: PasswordBody, request: Request,
    session: AuthenticatedSession = Depends(active_session),
    _csrf: None = Depends(require_csrf),
    db: sqlite3.Connection = Depends(get_db),
):
    client_ip = _limit(db, request, "change-password", session.email)
    row = db.execute("SELECT password_hash FROM local_credentials WHERE user_id=?", (session.user_id,)).fetchone()
    if not row or not verify_password(row["password_hash"], body.current_password):
        _failure(db, "change-password", client_ip, session.email)
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    if hmac.compare_digest(body.current_password.encode("utf-8"), body.new_password.encode("utf-8")):
        raise HTTPException(status_code=422, detail="Choose a different password")
    try:
        password_hash = hash_password(body.new_password)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    db.execute("BEGIN IMMEDIATE")
    try:
        changed = db.execute(
            "UPDATE local_credentials SET password_hash=?,must_change_password=0 "
            "WHERE user_id=? AND password_hash=?", (password_hash, session.user_id, row["password_hash"]),
        )
        if changed.rowcount != 1:
            db.rollback()
            raise HTTPException(status_code=409, detail="Password changed concurrently; sign in again")
        db.execute(
            "UPDATE sessions SET revoked_at=?,revoked_by=?,revocation_reason='password_changed' "
            "WHERE user_id=? AND revoked_at IS NULL",
            (utc_iso(), session.user_id, session.user_id),
        )
        new_cookie = create_session(db, session.user_id, request.app.state.settings)
        clear_auth_failures(db, "change-password", client_ip, session.email)
        audit(db, "password.changed", "SUCCESS", actor=session.user_id, target=session.user_id,
              request_id=request.state.request_id)
        db.commit()
    except (sqlite3.Error, ValueError):
        db.rollback()
        raise
    _, new_secret = new_cookie.split(".", 1)
    result = Response(status_code=204)
    result.headers.append("set-cookie", cookie_header(
        new_cookie, request.app.state.settings, max_age=request.app.state.settings.session_max_age,
    ))
    result.headers["X-CSRF-Token"] = csrf_token(new_secret)
    result.headers["Cache-Control"] = "private, no-store"
    return result
