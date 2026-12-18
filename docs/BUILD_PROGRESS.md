# BUILD_PROGRESS
Last updated: 2026-12-01 by Antigravity    Current milestone: M0 EOD Hostable Build    Branch: feat/eod-hostable-build

## Hosting Decision
- **Option 1 (Selected):** Tailscale Funnel → Windows Host (free permanent HTTPS URL, no domain required, full RTX 5080 access, zero bandwidth caps).
- **Keyboard shortcuts:** Removed from scope per user request.
- **Video transcription & translation:** Deferred to post-EOD sidecar phase (`faster-whisper` on RTX 5080) so `backend/engine/DigUp` remains untouched.

## Blockers / HUMAN actions pending
- On Windows host: install Tailscale + enable Funnel, run `deploy\init-env.ps1`, set `IIHS_PUBLIC_ORIGIN` and `IIHS_ALLOWED_ORIGINS` to your `.ts.net` HTTPS URL, run `nvidia-smi` + `digup speed`, and double-click `Start-DigUp.bat`.
- Legal/HR sign-off and model licence decision (YuNet+SFace vs ArcFace) before enrolling real IIHS employee data.

## Milestone status
- Phase 0 (Cleanup, Origin/CSRF, CSP, /healthz) .......... Done and verified (215 backend / 48 frontend tests green)
- Live Preview (local dev servers + browser) ............. Done and verified (HTTP 200, 0 console/CSP errors)
- Phase 1 (Epic 2 ph 3-5: thumbnails, disk cache, ETag) .. Done and verified (218 backend / 48 frontend tests green)
- Phase 2 (Simple UI pass & remove shortcuts) ............ Done and verified (0 lint warnings, 50 frontend tests green)
- Phase 3 (Guarded indexing Epic 7-lite) ................. Done and verified (223 backend tests green)
- Phase 4 (Windows + Tailscale Funnel hosting package) ... Done and verified (scripts, runbook, production build)

## Next step
Deploy on the Windows RTX 5080 workstation via `docs/HOSTING_WINDOWS.md`, run the Mac Safari/Chrome checklist, then begin post-EOD phases (Epic 21 auto face scan + zip enrollment, Epic 20 private/team drives, and Whisper video transcription/translation sidecar).
