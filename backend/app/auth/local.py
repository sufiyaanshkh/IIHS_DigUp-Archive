from __future__ import annotations

import hashlib
import re
import sqlite3
import time
import unicodedata
import uuid

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

from app.auth.sessions import audit, utc_iso

_hasher = PasswordHasher()
_dummy_hash = _hasher.hash("not-a-real-user-password")
_email_pattern = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{1,63}$")


def normalize_email(value: str) -> str:
    email = value.strip().casefold()
    if len(email) > 254 or not _email_pattern.fullmatch(email):
        raise ValueError("Enter a valid email address")
    return email


def validate_name(value: str) -> str:
    name = value.strip()
    if not 2 <= len(name) <= 120:
        raise ValueError("Name must contain 2 to 120 characters")
    return name


def hash_password(password: str) -> str:
    if not 8 <= len(password) <= 128 or len(password.encode("utf-8")) > 512:
        raise ValueError("Password must contain 8 to 128 characters")
    if not (re.search(r"[A-Za-z]", password) and re.search(r"[0-9]", password)
            and any(unicodedata.category(character)[0] in ("P", "S") for character in password)):
        raise ValueError("Password must contain a letter, a number, and a special character")
    return _hasher.hash(password)


def verify_password(encoded: str | None, password: str) -> bool:
    if len(password.encode("utf-8")) > 512:
        return False
    try:
        return _hasher.verify(encoded or _dummy_hash, password) and encoded is not None
    except VerifyMismatchError:
        return False


def create_local_user(
    db: sqlite3.Connection, *, email: str, display_name: str, password_hash: str,
    role: str, must_change_password: bool, actor: str | None, request_id: str | None,
    pending_approval: bool = False,
) -> str:
    email = normalize_email(email)
    name = validate_name(display_name)
    user_id = str(uuid.uuid4())
    now = utc_iso()
    status = "SUSPENDED" if pending_approval else "ACTIVE"
    db.execute(
        "INSERT INTO users(id,entra_tenant_id,entra_object_id,email,display_name,role,status,"
        "status_change_reason,created_at,updated_at) VALUES(?,NULL,NULL,?,?,?,?,?,?,?)",
        (user_id, email, name, role, status,
         "pending_registration_approval" if pending_approval else None, now, now),
    )
    db.execute(
        "INSERT INTO local_credentials(user_id,email_normalized,password_hash,must_change_password) "
        "VALUES(?,?,?,?)", (user_id, email, password_hash, int(must_change_password)),
    )
    audit(db, "user.created", "SUCCESS", actor=actor, target=user_id,
          after=f'{{"role":"{role}","status":"{status}"}}',
          request_id=request_id)
    return user_id


def check_rate_limit(
    db: sqlite3.Connection,
    category: str,
    client: str | None = None,
    *,
    limit: int = 20,
    window_seconds: int = 900,
) -> bool:
    raw_key = f"{category}:{client}" if client is not None else category
    key = hashlib.sha256(raw_key.encode()).hexdigest()
    now = int(time.time())
    db.execute("BEGIN IMMEDIATE")
    try:
        db.execute("DELETE FROM local_auth_attempts WHERE window_start < ?", (now - window_seconds,))
        row = db.execute("SELECT attempts,window_start FROM local_auth_attempts WHERE key=?", (key,)).fetchone()
        if row and row["window_start"] > now - window_seconds:
            attempts = row["attempts"] + 1
            db.execute("UPDATE local_auth_attempts SET attempts=? WHERE key=?", (attempts, key))
        else:
            attempts = 1
            db.execute("INSERT OR REPLACE INTO local_auth_attempts(key,attempts,window_start) VALUES(?,?,?)",
                       (key, attempts, now))
        db.commit()
        return attempts <= limit
    except sqlite3.Error:
        db.rollback()
        raise


def _rate_limit_keys(category: str, client_ip: str, identity: str | None) -> tuple[str, ...]:
    values = [f"{category}:ip:{client_ip}"]
    if identity:
        values.append(f"{category}:identity:{identity}")
    return tuple(hashlib.sha256(value.encode()).hexdigest() for value in values)


def rate_limit_retry_after(
    db: sqlite3.Connection, category: str, client_ip: str, identity: str | None = None,
    *, limit: int = 20, window_seconds: int = 900,
) -> int | None:
    now = int(time.time())
    retry_after = []
    for key in _rate_limit_keys(category, client_ip, identity):
        row = db.execute("SELECT attempts,window_start FROM local_auth_attempts WHERE key=?", (key,)).fetchone()
        if row and row["window_start"] > now - window_seconds and row["attempts"] >= limit:
            retry_after.append(max(1, row["window_start"] + window_seconds - now))
    return max(retry_after) if retry_after else None


def record_auth_failure(
    db: sqlite3.Connection, category: str, client_ip: str, identity: str | None = None,
    *, window_seconds: int = 900,
) -> None:
    now = int(time.time())
    owns_transaction = not db.in_transaction
    if owns_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        for key in _rate_limit_keys(category, client_ip, identity):
            row = db.execute("SELECT attempts,window_start FROM local_auth_attempts WHERE key=?", (key,)).fetchone()
            if row and row["window_start"] > now - window_seconds:
                db.execute("UPDATE local_auth_attempts SET attempts=? WHERE key=?", (row["attempts"] + 1, key))
            else:
                db.execute(
                    "INSERT OR REPLACE INTO local_auth_attempts(key,attempts,window_start) VALUES(?,?,?)",
                    (key, 1, now),
                )
        if owns_transaction:
            db.commit()
    except sqlite3.Error:
        if owns_transaction:
            db.rollback()
        raise


def clear_auth_failures(
    db: sqlite3.Connection, category: str, client_ip: str, identity: str | None = None,
    *, clear_ip: bool = True,
) -> None:
    keys: list[str] = []
    if clear_ip:
        keys.append(hashlib.sha256(f"{category}:ip:{client_ip}".encode()).hexdigest())
    if identity:
        keys.append(hashlib.sha256(f"{category}:identity:{identity}".encode()).hexdigest())
    if keys:
        db.executemany("DELETE FROM local_auth_attempts WHERE key=?", ((key,) for key in keys))
