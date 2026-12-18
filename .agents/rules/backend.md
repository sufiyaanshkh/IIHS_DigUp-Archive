Scope: backend/**
- FastAPI app in backend/app. Auth DB migrations live in backend/app/auth/migrations; add a new numbered migration for any schema change.
- Use the request-scoped get_db dependency for auth DB access. Do not open ad hoc connections in routes.
- DigUp is reached only through the adapter in backend/app/engine. Never write to the DigUp index.
- Media handles are session-bound, never expose paths, and return 404 when unknown or expired.
- Every new endpoint: role check, CSRF on writes, audit row, rate limit, tests for the unauthorized and cross-session cases.
