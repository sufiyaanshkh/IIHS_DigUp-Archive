from __future__ import annotations

import ipaddress
import os
from dataclasses import dataclass
from urllib.parse import urlsplit


@dataclass(frozen=True)
class Settings:
    tenant_id: str | None
    client_id: str | None
    client_secret: str | None
    redirect_uri: str | None
    session_max_age: int
    cookie_secure: bool
    public_origin: str | None
    demo_registration_allowed: bool = False
    environment: str = "development"
    trusted_proxies: tuple[str, ...] = ()
    allowed_origins: tuple[str, ...] = ()

    @classmethod
    def from_env(cls) -> "Settings":
        raw_age = os.getenv("IIHS_SESSION_MAX_AGE_SECONDS", "43200")
        try:
            age = int(raw_age)
        except ValueError as exc:
            raise ValueError("IIHS_SESSION_MAX_AGE_SECONDS must be an integer") from exc
        if not 1 <= age <= 43200:
            raise ValueError("IIHS_SESSION_MAX_AGE_SECONDS must be between 1 and 43200")
        trusted_proxies = tuple(
            str(ipaddress.ip_network(item.strip(), strict=False))
            for item in os.getenv("IIHS_TRUSTED_PROXIES", "").split(",")
            if item.strip()
        )
        allowed_origins = tuple(
            item.strip().rstrip("/")
            for item in os.getenv("IIHS_ALLOWED_ORIGINS", "").split(",")
            if item.strip()
        )
        return cls(
            tenant_id=os.getenv("IIHS_ENTRA_TENANT_ID"),
            client_id=os.getenv("IIHS_ENTRA_CLIENT_ID"),
            client_secret=os.getenv("IIHS_ENTRA_CLIENT_SECRET"),
            redirect_uri=os.getenv("IIHS_ENTRA_REDIRECT_URI"),
            session_max_age=age,
            cookie_secure=True,
            public_origin=os.getenv("IIHS_PUBLIC_ORIGIN"),
            demo_registration_allowed=os.getenv("IIHS_DEMO_REGISTRATION_ALLOWED") == "1",
            environment=os.getenv("IIHS_ENV", "development").strip().lower(),
            trusted_proxies=trusted_proxies,
            allowed_origins=allowed_origins,
        )

    def validate(self) -> None:
        for raw_origin in self.allowed_origins:
            if "*" in raw_origin:
                raise ValueError("Wildcards are not allowed in IIHS_ALLOWED_ORIGINS")
            parsed = urlsplit(raw_origin)
            if (
                parsed.scheme not in ("http", "https")
                or not parsed.netloc
                or parsed.path not in ("", "/")
                or parsed.username
                or parsed.password
                or parsed.query
                or parsed.fragment
            ):
                raise ValueError(f"Invalid origin in IIHS_ALLOWED_ORIGINS: {raw_origin!r}")
        if self.environment != "production":
            return
        if not self.public_origin:
            raise ValueError("IIHS_PUBLIC_ORIGIN is required in production")
        origin = urlsplit(self.public_origin)
        if (origin.scheme != "https" or not origin.netloc or origin.path not in ("", "/")
                or origin.username or origin.password or origin.query or origin.fragment):
            raise ValueError("IIHS_PUBLIC_ORIGIN must be an HTTPS origin in production")
        if not self.cookie_secure:
            raise ValueError("Secure session cookies are required in production")

    @property
    def entra_ready(self) -> bool:
        return all((self.tenant_id, self.client_id, self.client_secret, self.redirect_uri))
