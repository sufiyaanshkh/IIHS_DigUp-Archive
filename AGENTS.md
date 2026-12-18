# Repository agent rules

This repository is the IIHS DigUp Web wrapper around the pinned DigUp engine.
Read [the feature parity tracker](docs/DIGUP_FEATURE_PARITY.md) before changing
user-facing behavior. Keep the engine unmodified and use only its existing
service protocols and read-only index access.

HARD RULES
1. Never modify backend/engine/DigUp, the model files, llama.cpp or the index schema. Talk to the engine only through: digup search-service and digup index-service (JSON lines), one-shot CLI jobs (estimate, speed, download-model, status, eval), and read-only SQLite (mode=ro, check PRAGMA user_version == 5).
2. Stack is fixed: Python 3 + FastAPI, Next.js 16 + React 19 + TypeScript + Tailwind 4, SQLite. A new dependency needs a one-line justification in the PR.
3. Exactly one writer to the DigUp index: the web-owned index service. Never open the index read-write from the API.
4. The backend is the security boundary: role check + CSRF + audit_action on every mutation; paths resolved and contained in configured roots; no absolute paths in responses; no shell=True; subprocess argument arrays only.
5. Every change has tests. Backend: cd backend && .venv/bin/python -m unittest discover -s tests. Frontend: npm run lint, npx tsc --noEmit, node --test tests/*.test.mjs. Never weaken or delete a test to make a change pass.
6. One epic per PR, one commit per phase, conventional commit messages.
7. If a requirement conflicts with these rules, stop and explain in the PR description. Do not work around it.
8. Never hardcode secrets, model hashes or machine paths.
9. FACES: Biometric code lives only in `backend/app/faces` and the People UI.
Never return or log embeddings. Never store embeddings of unmatched faces
unless the admin retention policy says so. Never add age, gender or emotion
inference. Every faces endpoint needs an admin or reviewer role check, CSRF on
writes, and an audit row. The feature must be removable by setting
`IIHS_FACES_ENABLED=false` with no effect on DigUp search. Do not change
`backend/engine/DigUp`.

OPERATING RULES
- Report the exact commands you ran and their results. Never say a check passed that you did not run. List what you could not verify.
- Never open, print, search or copy IIHS_FACES_DIR, faces.sqlite, auth.sqlite, model folders, .env files or ~/FaceTest.
- Ask before any destructive action: deleting files, purge or kill-switch flows, git reset --hard, force push, dropping tables.
- Before editing for a new epic: list the files you will touch and wait for approval.

DONE = tests green, parity doc updated, new endpoints document role, CSRF, audit and rate limit, no new lint or type warnings, backend/engine unchanged (git diff --stat -- backend/engine is empty).
