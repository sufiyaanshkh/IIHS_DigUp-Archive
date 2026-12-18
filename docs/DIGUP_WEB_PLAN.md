# DigUp Web: Parity Plan and Agent Prompts

For the IIHS Media Archive repo (sufiyaanshkh/IIHS\_DigUp-Archive). Written from the DigUp source at the commit your repo pins (dc2651ad) and from your current web code. I have not run either end to end, so every epic ends with acceptance tests that must prove it.

## 1. Ground rules: what must not change

- The engine is a black box. Do not edit backend/engine/DigUp (Swift), the model (EmbeddingGemma 2, ggml-org Q8\_0 through llama.cpp), the embedding space, the FTS5 ranking or the index schema (SQLite user\_version 5).
- Allowed channels to the engine: (a) `digup search-service` JSON lines, long-lived; (b) `digup index-service` JSON lines, single owner; (c) one-shot CLI jobs: `estimate`, `speed`, `download-model`, `status`, `eval`; (d) read-only SQLite queries (`mode=ro`) on the index.
- The stack stays: Python/FastAPI, Next.js/React/TypeScript/Tailwind, SQLite. Any new library needs a one-line justification.
- All new work lives in the wrapper layer: backend/app and frontend/src.

## 2. Honest scope: what 'every desktop feature' means in a browser

DigUp's features fall into three groups.

1. **Engine features** (search, indexing, estimates, model download, code index, status): fully doable through the channels above.
2. **UI features** (panel, grid, filters, previews, shortcuts, onboarding): fully doable. The global hotkey becomes Cmd/Ctrl+K inside the app.
3. **OS features** (global hotkey, Finder reveal, Quick Look, drag-out, tray, launch at login, auto-updater, open in editor): a browser cannot do these. Each gets an equivalent that completes the same task, plus an optional Local Companion (Epic 16) for actions that need the user's own machine. The parity table says which is which.

Two deployment facts decide what is possible:

- Screenshot text OCR, legacy .doc, RAW photos and SVG are read only by the macOS build of the engine. For full read-parity, host the backend on Apple Silicon macOS. A Linux host works, with those gaps.
- The first pass is slow on machines without a good GPU. Run `digup estimate` and `digup speed` on the host before promising dates.

## 3. Target architecture

```
Browser (Next.js UI, PWA)
   | HTTPS
Reverse proxy (Caddy) -> Next.js :3017 -> rewrites -> FastAPI :8017

FastAPI
  Auth / RBAC / CSRF / audit        (auth.sqlite)
  JobManager + SSE /api/events      (estimate, speed, model download, index run, eval)
  SearchBridge   <-stdin/stdout->   digup search-service  (one process, warm encoder)
  IndexOwner     <-stdin/stdout->   digup index-service   (single writer, lock, snapshots, guard)
  Index reader   sqlite mode=ro     (browse, segment binding)
  Watcher, Scheduler, PowerPolicy
  Media: handles table, render cache, range streaming
  Companion tickets (optional)
```

Design decisions:

- **D1 One writer.** Only the web-owned index service writes the DigUp index. If a desktop DigUp runs on the same index, the web app goes read-only and says so.
- **D2 Persistent handles.** The in-memory handle dict becomes a table, so handles survive restarts and extra workers and are not evicted by other users.
- **D3 One event stream.** Server-sent events replace polling for status, indexing, model download and jobs.
- **D4 One search process.** Requests go through a queue with an LRU cache keyed by index generation, in-flight dedupe and per-user rate limits.
- **D5 Guarded indexing.** The engine can drop records for folders it could not read, so the web wrapper adds preflight checks, snapshots and a post-run guard. The engine is not changed.
- **D6 Equivalents for OS features,** with an opt-in companion where a real local action is required.
- **D7 Capacity.** Vectors are 768-dimensional fp16, about 1.5 GB of RAM per million vectors, scanned brute-force. Measure `timings_ms` as the archive grows.

## 4. Master prompt (save as AGENTS.md in the repo root)

Paste this into AGENTS.md. If an agent does not read that file, paste it at the start of every task.

```
# AGENTS.md
Project: IIHS Media Archive = web UI + FastAPI adapter around the DigUp engine (backend/engine/DigUp, git submodule pinned at dc2651ad8299160bbe91e972f857e1a1599a8419). Goal: every DigUp desktop capability is usable from the browser. Read docs/DIGUP_FEATURE_PARITY.md before any task and update the row you touch.

HARD RULES
1. Never modify backend/engine/DigUp, the model files, llama.cpp or the index schema. Talk to the engine only through: digup search-service and digup index-service (JSON lines on stdin/stdout), one-shot CLI jobs (estimate, speed, download-model, status, eval) and read-only SQLite (mode=ro, check PRAGMA user_version == 5).
2. Stack is fixed: Python 3 + FastAPI, Next.js 16 + React 19 + TypeScript + Tailwind 4, SQLite. A new dependency needs a one-line justification in the PR.
3. Exactly one writer to the DigUp index: the web-owned index service. Never open the index read-write from the API.
4. The backend is the security boundary: role check + CSRF + audit_action on every mutation; paths resolved and contained in configured roots; no absolute paths in responses; no shell=True; subprocess argument arrays only.
5. Every change has tests. Backend: cd backend && python -m unittest discover -s tests -p 'test_*.py'. Frontend: npm run lint, npx tsc --noEmit, and the node tests in frontend/tests (add an npm test script if missing). Never weaken or delete an existing test to make a change pass.
6. One epic per PR, small commits, conventional commit messages. State plainly what you could not verify.
7. If a requirement conflicts with these rules, stop and explain the conflict in the PR description. Do not work around it.
8. Never hardcode secrets, model hashes or machine paths. Read them from config or from the engine's own output.

DEFINITION OF DONE: tests green; parity doc updated; any new endpoint documents its role, CSRF, audit and rate limit; no new lint or type warnings; screenshots attached for UI changes.
```

## 5. Parity map: every desktop capability and how the web delivers it

| Desktop capability | Web delivery | Epic |
| --- | --- | --- |
| Meaning plus exact-word search; honest 'nothing stands out' | Existing search-service bridge; show the no-strong-match state | 5, 13 |
| Live typing: words at once, meaning after a pause, embed-ahead | Per-keystroke embed\_ahead, cancellable requests | 5 |
| Kind filters with counts (Screenshots, Images, Documents, Video, Audio, Code) and number shortcuts | Chips plus Cmd/Ctrl+1..6 | 13 |
| 'N weaker matches' fold; reason line per hit | From the `strong` count and segment kind | 13 |
| Floating panel on a global hotkey | Cmd/Ctrl+K palette, rebindable, installable PWA | 13 |
| Big window with picture grid (Cmd+O) | Grid mode with preview pane | 13 |
| Search home: tips, examples, counts | Home state with live counts | 13 |
| Code search with `code:` | Prefix plus Code chip | 12 |
| Open at page, moment or line | Viewer at loc; editor URL schemes for code | 14, 12 |
| Space for big preview at page or moment | Lightbox | 14 |
| Reveal in Finder or Explorer | Copy path; Companion 'Show in folder' | 16 |
| Copy file (Cmd+C) | Clipboard API for images, download otherwise; Companion for real file copy | 14, 16 |
| Drag a file out | Chromium DownloadURL drag, else download | 14 |
| Query words marked on the PDF page | pdf.js text-layer highlight | 14 |
| Thumbnail shows the matching frame or page | `render` op with disk cache | 2 |
| Passage text, code lines, cell spans | Segment-text endpoint bound to the file | 6 |
| HEIC and other non-web pictures | `render` op fallback | 14 |
| Onboarding (what it does, folders with estimates, shortcut, code step) | Wizard | 15 |
| Pick folders: whole, minus subfolders, or only some | Tri-state tree with the ported selection rule | 8 |
| Per-folder estimates (time, files, code index size) | Estimate jobs | 8 |
| Per-folder progress and states (done, partial, pending, failed, skipped, unfinished) | SSE plus index page | 3, 7 |
| Index now, stop, pause, backfill on or off | IndexOwner | 7 |
| Automatic change detection | Server-side watcher | 10 |
| Unplugged-volume safety | Preflight plus post-run guard | 7, 10 |
| Index only at set hours | Scheduler | 11 |
| Index on battery, low power, thermal hold | Power policy | 11 |
| Skip folders and file types | Existing, extended | 8 |
| Remove a folder (its files leave the index) | Confirm with preview, owner-run prune | 7 |
| Unreadable files and the runaway-file watchdog | Failed-files list; restart on exit 75 | 7 |
| Model download with resume and hash check, use own files, copy links | Download job and import | 9 |
| Speed check, processor-only option, encoder idle, prewarm, reload | Jobs and admin settings | 9, 5 |
| Storage sizes | Existing endpoint | 9 |
| Code folders, skip, per-repo estimate, index size | UI plus `estimate --code` | 12 |
| Turn off code search (delete code index) | Confirm plus snapshot | 12 |
| Open code in the chosen editor at the line | URL schemes plus path mapping | 12 |
| Code catches up after 60 s of quiet | Watcher | 10 |
| Global hotkey; launch at login | In-app shortcut; launchd or systemd service | 13, 18 |
| Update check; version | Admin version panel, optional daily release check | 15 |
| Menu-bar or tray status | Status pill, notifications, PWA badge | 15 |
| About, licenses, privacy | About page | 15 |
| CLI: status, eval | Admin Quality Lab | 17 |

Behaviors the engine keeps by itself, so they need no work: what it never reads (keys, hidden folders, caches, datasets, code projects except screenshots, cloud-only files), first 30 pages of long PDFs first with a 5,000-page cap, 30-second overlapping audio windows, a frame per shot plus the soundtrack for video. Epic 15 documents them in the UI.

## 6. Order of work

1, 2, 3 first (security, handles, events). Then 4 and 5 in parallel, then 6, 7, 8, 9, 12, 10, 11, 13, 14, 15, 16, 17, 18, 19. Epics 1, 2 and 7 are gates: do not start 10 or 11 before 7 is merged.

## 7. Epic prompts

Give an agent one epic at a time. Each prompt assumes AGENTS.md is present.

### Epic 1: Security and session hardening (P0)

```
Read AGENTS.md. Goal: close the auth and request-handling gaps found in review. Files: backend/app/auth/local.py, backend/app/api/routes/local_auth.py, backend/app/auth/sessions.py, backend/app/auth/authorization.py, backend/app/auth/database.py, backend/app/main.py, backend/app/core/config.py, frontend/next.config.ts, frontend/src/lib/archive-api.ts.
1. Rate limit: check_rate_limit keys on request.client.host, which is always the proxy (127.0.0.1) behind Next.js, so all users share one bucket, and successful logins count. Add IIHS_TRUSTED_PROXIES; read X-Forwarded-For only when the direct peer is trusted. Limit by IP and by normalized email separately, count failures only, clear on success, return 429 with Retry-After.
2. When IIHS_ENV=production, refuse to start unless IIHS_PUBLIC_ORIGIN is set and https and cookie_secure is true.
3. main.py request_id middleware swallows exceptions: log them with the request id, return it in an X-Request-ID header, keep the response body generic.
4. Sessions: write last_seen_at at most once a minute; use one SQLite connection per request through a Depends generator; chmod the DB once at startup, not on every connect.
5. Add security headers in next.config.ts headers(): CSP (default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'), X-Content-Type-Options, Referrer-Policy, Permissions-Policy. Keep next dev working.
6. Registration must answer identically for new and existing emails.
7. archive-api.ts csrfHeaders() calls /auth/session before every write: cache the token in React Query and refetch only on 403.
Tests: fake proxy headers, 21st failed login blocked, success not counted, production startup refusal, header presence, identical registration responses. Done when all pass and no existing test was edited to pass.
```

### Epic 2: Persistent handles, thumbnails and caching (P0)

```
Read AGENTS.md. Goal: stop handle eviction and make thumbnails fast and cacheable. Files: backend/app/engine/supervisor.py (MediaReference, _register_hit, _expire_handles, media), backend/app/api/routes/archive.py (preview, frame, stream, download), frontend/src/components/archive/results-grid.tsx.
1. Replace the in-memory _media dict with a media_handles table in the auth DB (new migration): random 24-byte urlsafe id, session_id, root_id, relative_path, file size and mtime_ns at registration, kind, segment_id, loc, loc_end, code flag, index_generation, expires_at. Keep a small in-process LRU in front and purge expired rows on a timer. Handles must survive restarts and multiple workers, stay bound to the session, and never expose paths.
2. Return 404 for an unknown or expired handle on every route (preview currently returns 415).
3. Grid thumbnails request preview with pixels=320; the viewer uses 1024 to 2048. Add a disk render cache (var/cache/previews) keyed by file identity, loc and pixels, because the engine wipes its own previews at start.
4. Cache-Control: private, max-age=3600 with an ETag from that key and 304 on If-None-Match for preview and frame. Keep no-store for metadata, checksum and download.
5. Sliding TTL (30 min, extended on use, 24 h maximum). If a handle expired, the UI silently re-runs the search and keeps the selection.
Tests: handle survives an app restart; another session cannot use it; 304 path; no eviction with 5,000 handles. Done when thumbnails for 100 results are small, cached and stable.
```

### Epic 3: Job manager and event stream (P0)

```
Read AGENTS.md. Goal: one JobManager and one event stream so the UI stops polling. New: backend/app/jobs/manager.py, backend/app/api/routes/events.py. Change: frontend/src/components/archive/archive-shell.tsx and providers.tsx.
- JobManager: job types estimate, speed, model_download, index_run, eval; states queued, running, succeeded, failed, cancelled; progress 0..1 plus message; cancel(); per-type concurrency limit; summary rows persisted in the auth DB (new migration); JSON-lines output captured from CLI subprocesses with asyncio.create_subprocess_exec, argument arrays only, environment from EngineSettings.process_environment().
- GET /api/events as text/event-stream with cookie auth, a 15 s heartbeat, Last-Event-ID resume from a 500-event ring buffer, and role filtering (admin-only events never reach other roles). Event names: engine.status, index.progress, index.state, model.progress, job.updated, notice.
- Frontend: a single EventSource in providers.tsx feeding React Query caches; remove the 10 s health and 30 s engine polling; show a reconnecting state.
Tests: ring-buffer resume, role filtering, cancel kills the process, no zombie processes. Done when idle tabs make no periodic API calls.
```

### Epic 4: Index-backed folder browsing (P1)

```
Read AGENTS.md. Goal: fast browsing for archives of hundreds of thousands of files. Files: backend/app/api/routes/archive.py (browse_archive, _scan_archive_folder), frontend all-archive-shell.tsx.
- Read the listing from the index: open index.sqlite with mode=ro, require PRAGMA user_version == 5 (otherwise fall back and show a banner). Read Sources/DigUpKit/IndexStore.swift create() for the files table columns and indexes. Query by path-prefix range for the folder; ORDER BY, LIMIT and OFFSET in SQL; COUNT for the total; GROUP BY for per-folder and per-kind counts.
- Files not yet indexed: use a cached directory walk refreshed by watcher events (Epic 10) or a manual refresh, never a walk per request. Mark them 'unindexed'.
- Keep the existing containment, exclusion, symlink and hidden-file rules exactly; add traversal and excluded-folder tests.
- Add a facets endpoint (counts by kind, state, extension) for the filter UI.
- Benchmark on a generated tree of 200k files. Target p95 under 300 ms per page.
```

### Epic 5: Search pipeline (P1)

```
Read AGENTS.md. Goal: responsive, cheaper search. Files: supervisor.py (SearchProcess, DigUpAdapter.search), archive.py /search, frontend archive-shell.tsx and archive-api.ts.
- embed_ahead: on each keystroke (debounced 60 ms) send {op:'embed_ahead', q, code} so the pause's vector is already cached. Check whether the bridge supports the op; add it if missing (a JSON line only, engine untouched).
- Replace the four parallel queries (prefix and final, filtered and unfiltered) with at most two: one unfiltered request (limit 120, the desktop window's limit) for counts and the weaker-matches fold, plus one kind-filtered request only when a filter is active. Use AbortController and drop stale responses.
- Server: one async queue to the search process; LRU cache keyed by (query, kinds, mode, limit, code, index_generation); dedupe identical in-flight requests; per-user rate limit; on timeout return 504 with a 'warming up' hint when the encoder state is starting.
- Return index_generation and timings in the response; bump the generation on every reload.
- Call prewarm when the search page opens (the desktop does this when its panel opens) and show the encoder state.
Tests: cache hit and miss, in-flight dedupe, cancellation, stale-response drop.
```

### Epic 6: Passage text bound to the file (P1)

This closes parity row 20, which your doc marks Blocked. The hit that creates a handle already carries its segment\_id, and the engine's segments table has a `file` column, so the web adapter can bind them safely.

```
Read AGENTS.md. Goal: show the full matched passage safely. Files: supervisor.py, archive.py, frontend preview-pane.tsx, docs/DIGUP_FEATURE_PARITY.md.
1. Store segment_id, file size, mtime_ns and index_generation in the media handle (Epic 2).
2. New GET /api/media/{handle}/passage: (a) re-stat the file and require size and mtime_ns equal to the values stored at registration; (b) in a read-only SQLite connection run: SELECT f.path FROM segments s JOIN files f ON f.id = s.file WHERE s.id = ? and require the path to equal the handle's path; (c) only then send {op:'text', segment, code} to search-service. Any mismatch returns 409 STALE_RESULT and the UI re-runs the search.
3. Cap the response size; text/plain; X-Content-Type-Options: nosniff; Cache-Control: private, no-store.
4. UI: a 'Why it matched' block with the passage, the marked words in bold, code stretches with line numbers (loc to loc_end), spreadsheet cell spans, expand and collapse.
5. Parity doc: row 20 Implemented. Row 21 (summaries) becomes 'Not present in desktop': the engine's summaries op describes folders, not documents.
Tests: a reused segment id after reindexing returns 409; another session gets 404; oversized text is capped.
```

### Epic 7: Web-owned index service with safety guards (P0 gate)

```
Read AGENTS.md. Goal: let the web app run the DigUp index service safely (parity rows 31-33, 37, currently blocked by a 409). The engine is unchanged; we wrap it with guards. Files: supervisor.py (IndexJob), archive.py (/indexing/*), new backend/app/indexing/owner.py.
1. Single owner: take an exclusive lock file var/index.owner.lock. If a desktop DigUp or another index-service process uses the same index directory (psutil scan), stay read-only and show a banner.
2. Preflight before every sync: each root exists and is readable; walk each root with os.scandir and collect PermissionError or OSError subtrees. Any problem blocks the run, reported per folder, unless an admin explicitly overrides it.
3. Snapshot: before each sync copy index.sqlite and code.sqlite with the sqlite3 backup API into var/snapshots/, keep the last 3, and require free space of at least 1.2x the index size.
4. Post-run guard: compare file counts per root before and after. If more than 5 percent disappear, or a missing or unreadable event was seen, mark the run NEEDS_REVIEW and restore the snapshot (policy configurable).
5. Commands to the helper over stdin: sync, sync code, stop, backfill on, backfill off. Pause = stop plus a held flag; resume = sync. Pass --memory-limit and --time-limit from settings. Never pass --prune except from an admin confirm dialog that shows how many files will be removed.
6. Exit code 75 (EX_TEMPFAIL) means the watchdog stopped on one file: start a new helper automatically and add that file to a Failed files list with the reason from the stopped event.
7. Forward events (missing, pruned, scanning, sync, file, rest, summary, waiting, idle, error, stopped, rescan, exit) to the event stream (Epic 3). After idle or summary, call search-service reload once (debounced) and bump index_generation.
8. Remove folder = remove the root, then an owner-run prune for that root after a confirm that previews the file count.
9. UI: index page with per-root counts by state (done, partial, pending, failed, skipped, unfinished), progress, Start, Pause, Resume, Stop, Backfill toggle, Failed files table, and 'waiting' reasons.
Tests: a fake index-service script emitting scripted events (including exit 75 and missing); the guard restores a snapshot; the lock refuses a second owner; an integration test with the real digup binary on a tiny folder when available (skip otherwise). Done when the 409 gate is replaced by these guards and the parity rows are updated.
```

### Epic 8: Folder selection rules and estimates (P1)

```
Read AGENTS.md. Goal: onboarding-grade folder choice. Sources of truth: backend/engine/DigUp/Sources/DigUpKit/FolderSelection.swift, Tests/DigUpKitTests/FolderSelectionTests.swift, Sources/DigUpApp/FolderChoices.swift, Estimates.swift. Files: backend/app/settings/service.py, routes.py, frontend settings-shell.tsx.
1. Port the rule exactly: a folder is searched if chosen and not skipped; a skip applies inside the chosen folders that contain it; a chosen folder inside a skipped one is searched whole; a folder the crawl never enters (hidden, .noindex, developer folders) is read only when chosen on its own. Implement it once in Python (authoritative) and mirror it in TypeScript. Derive shared JSON test vectors from the Swift tests and run them in both languages.
2. Estimates: job type estimate running `digup estimate <folder>... --json` (and `--code` for code roots), with exclusions passed as --exclude and --exclude-ext. Return per folder: files by kind, first-pass seconds, seconds for the rest of long files, code index bytes, one level of subfolders biggest first, and an unreadable flag. Cache by (path, exclusions hash, mtime), make it cancellable, stream it over SSE.
3. UI: tri-state checkbox tree (all, some, none) with one level of subfolders, estimate chips, an 'Add folders' sheet listing usual locations not yet searched plus a browser for server folders. Nothing applies until Add or Continue, and the apply is atomic.
4. Show the plain-language reading rules (what is never read) next to the list.
Tests: shared vectors in both languages, estimate JSON parsing from a fixture, cancellation.
```

### Epic 9: Model lifecycle, speed check, processor-only (P1)

```
Read AGENTS.md. Goal: parity rows 39 and 46 plus the speed check. Files: backend/app/settings/*, backend/app/core/engine_config.py, supervisor.py, new backend/app/model/service.py, frontend settings-shell.tsx.
1. Model status: GET /api/model with installed or missing, file sizes, hash verified, and the model version recorded in the index meta table (read-only). Show a banner when the index was built by a different model version than the installed one; never re-embed automatically.
2. Download: job type model_download running `digup download-model --to <dir>` (JSON lines). Show per-file progress, speed, resume after a restart (the engine resumes .partial files), retry states, and 'disk full' and 'checksum failed, waiting for you' states with a Retry button. Start automatically at first run, or when an engine update needs a new model, only if an admin enabled that.
3. Use your own files: (a) an admin enters server paths of the two model files and the app copies them in after the engine's own size and SHA-256 check (take names and hashes from the engine's output or Sources/DigUpKit/ModelFiles.swift at build time, never hardcode); (b) a resumable chunked upload endpoint for admins; (c) a 'Copy links' button listing the Hugging Face URLs for networks that block them; (d) reuse files already in the Hugging Face cache.
4. Speed check: job type speed running `digup speed --model --if-needed --json`; show this machine's speed against the reference, the costs.json measurements and a first-pass time warning. Do not run it while indexing.
5. Processor-only: read backend/engine/DigUp/shell/src-tauri (search for set_processor_only) to find exactly how the helper is told to skip the GPU (flag or environment variable). Expose it as an admin setting that restarts both services, and show which device was selected.
6. Settings completion: encoder idle seconds (the desktop default is 600; make the adapter default match), prewarm and reload buttons, storage sizes.
Tests: JSON-line fixtures for progress, resume and checksum failure; a hash mismatch never installs a file; upload resume.
```

### Epic 10: Change monitoring and volumes (P2)

```
Read AGENTS.md. Goal: parity rows 34 and 37 plus code catch-up. Depends on Epic 7. New: backend/app/indexing/watcher.py.
1. Watch every root and code root on the server (watchfiles or watchdog; justify the choice). Ignore hidden and .noindex folders and the engine's own index and preview directories.
2. Debounce events. A change in a normal folder sends 'sync' to the owner within a few seconds (new files index right away on any power source). A change in a code folder waits for codeQuietSeconds of quiet (default 60, configurable), then sends 'sync code'.
3. On watcher overflow or error, schedule one full sync instead of trusting partial events.
4. Volumes: check mounts every 30 s and on 'missing' events. An offline root is shown as offline, its files stay searchable and are flagged 'source unavailable' when opened; never trigger a prune because of it. On return, run a guarded sync (Epic 7).
5. The watcher also refreshes the unindexed-files cache used by browsing (Epic 4).
Tests: debounce timing with a fake clock, the code quiet period, the overflow fallback, the remount flow.
```

### Epic 11: Schedule and power policy (P2)

```
Read AGENTS.md. Goal: parity rows 35 and 36. Sources: Sources/DigUpKit/IndexHours.swift, Sources/DigUpApp/IndexSchedule.swift, PowerPolicy.swift. Depends on Epic 7. New: backend/app/indexing/policy.py.
1. Index hours: store start and end as minutes after midnight (default 01:00-07:00, off by default, hours kept while off). The window may cross midnight; equal start and end means all day. Compute the next boundary correctly across DST gaps (a skipped time counts as the next time that exists). Use a configurable server time zone (IIHS_TZ) and show it in the UI. Outside the window no helper runs (no crawl, no new files, no backfill); search always works. Use one asyncio timer for the next boundary, not polling.
2. Power policy: the first big pass (backfill) may run only when the machine is cool, not in Low Power Mode, and on AC if 'index on battery' is off (default on). New files always index right away. Read state with `pmset -g batt`, `pmset -g therm` and `pmset -g` (lowpowermode) on macOS, /sys/class/power_supply and thermal zones on Linux, psutil where available; unknown means allowed.
3. Send 'backfill off' or 'backfill on' to the owner when policy changes, and publish the human reason on the event stream ('Waiting for charger', 'Cooling down', 'Outside index hours until 01:00').
4. UI: the two settings (index on battery; index only at set hours with from and to times) and the reason in the status pill.
Tests: window math including midnight, DST and equal start and end; a policy matrix with fake power readers.
```

### Epic 12: Code search parity (P2)

```
Read AGENTS.md. Goal: parity rows 4, 28, 29 and 48. Sources: Sources/DigUpApp/CodeEditors.swift, CodeFolders.swift, SettingsWindow.swift (Code tab), Sources/DigUpKit/Rules.swift. Files: backend/app/settings/*, archive.py, frontend settings-shell.tsx and the results UI.
1. Code folders: keep the existing add and skip UI; add per-repo estimates (`digup estimate --code`) showing read time and the index size it would need; suggest repos found under the configured volumes using the project markers in Rules.swift and CodeFolders.swift.
2. Quiet period setting (codeQuietSeconds, default 60), used by the watcher (Epic 10).
3. Turn off code search: a confirmation dialog stating how much index will be deleted; snapshot first, stop the code part of the index service, call search-service {op:'folders', code_roots: []} so the searcher closes the file, then delete code.sqlite. Never while a run is active.
4. Result view: the code stretch with line numbers (loc to loc_end) and the line to open at; the Code chip and the `code:` prefix; code never appears in other searches (keep the existing check).
5. Open in editor at the line: a per-user editor preference (VS Code, Cursor, Zed, Sublime, JetBrains, Xcode, Notepad++, default app). Build links with each editor's URL scheme (for example vscode://file/PATH:LINE), using a configurable server-to-client path mapping, because the browser's machine is usually not the server. Fall back to 'Copy path:line'. Role-gated as today.
Tests: URL builders per editor, path mapping, turn-off safety, estimate fixtures.
```

### Epic 13: Search experience modes (P1)

```
Read AGENTS.md. Goal: the desktop search experience in the browser (parity rows 3, 5-7, 10, 15 and 41). Sources: Sources/DigUpApp/SearchPanel.swift, SearchWindow.swift, Results.swift, Moments.swift. Files: frontend/src/components/archive/*, store/search-store.ts. Frontend only, plus URL state.
1. Palette mode: Cmd/Ctrl+K opens an overlay with the search box and results grouped by kind, the selected result previewed large on the right. Keyword hits show on each keystroke; meaning results replace them after the pause, with a small 'refining' indicator. The shortcut is rebindable and stored per user. Add a web app manifest so the app installs as a PWA.
2. Window mode (Cmd/Ctrl+O): picture grid, kind chips (All, Screenshots, Images, Documents, Video, Audio, and Code when code roots exist) with counts and Cmd/Ctrl+1..n, and a preview pane with the reason line. Result limit 120.
3. Reason lines by segment kind: image 'Matches the picture' (screenshot: 'Matches what is on screen'), ocr 'Matches the text in it', frame 'Matches the frame at 0:06', audio 'Matches what is heard at 0:06', page 'Matches the text on p. 3', page image 'Matches p. 3', chunk 'Matches its text', name 'Matches its name', code 'Matches lines 12-20'.
4. Fold results far weaker than the best behind 'N weaker matches' using the strong count. If nothing stands out, say so honestly instead of showing noise.
5. Keys: arrows move (left and right only after you have arrowed, so they still move the cursor while typing), Enter opens at the page, moment or line, Space opens the big preview once you have arrowed, Esc clears, Cmd/Ctrl+C copies, Cmd/Ctrl+Enter 'show in folder'. A '?' overlay lists the shortcuts.
6. Search home: examples relevant to this archive, plus counts by kind from status. Put the query, filters, selection and page in the URL so Back and shared links work.
Tests: node tests for key handling (including IME composition), URL state round trip and fold logic; a manual checklist of every shortcut.
```

### Epic 14: Viewer, previews and file actions (P1)

```
Read AGENTS.md. Goal: parity rows 8, 9, 11-17 and 23. Sources: Sources/DigUpApp/Previews.swift, Moments.swift. Files: frontend preview-pane.tsx (split it into ImagePreview, DocumentPreview and MediaPlayer), archive.py.
1. Lightbox: Space or double-click opens it; next and previous, zoom and pan, Esc.
2. Moments: audio and video open at the match; show mm:ss chips and a scrubber instead of a seconds box; the video poster uses the matching frame (`render` op with loc).
3. PDF: page navigation with the `render` op, and a pdf.js viewer (justify pdfjs-dist) with the query words highlighted in the text layer. Add GET /api/media/{handle}/file as inline with Range support, nosniff and a sandboxing CSP, for PDFs only.
4. Pictures a browser cannot show (HEIC, TIFF, and RAW on macOS hosts) use the `render` op; unsupported media offers download.
5. Copy file: Clipboard API with an image/png ClipboardItem for pictures, otherwise copy a download link. Drag out: set DownloadURL on dragstart (Chromium), otherwise the download button.
6. Show only the metadata fields that exist; collapse the rest under 'More details'. Keep the checksum and EXIF endpoints and role rules.
7. Honor reduced motion; keep full keyboard access and ARIA labels.
Tests: moment parsing and clamping, PDF page bounds, the clipboard fallback, recovery from an expired handle.
```

### Epic 15: Onboarding, status pill, notifications, about (P2)

```
Read AGENTS.md. Goal: parity rows 24, 43, 44 and 49 plus the reading rules. Sources: Sources/DigUpApp/Onboarding.swift, StatusMenu.swift, Updates.swift, Resources/Acknowledgements.txt, scripts/licenses. Depends on Epics 3, 7, 8 and 9.
1. First-run wizard for admins: what it does, choose folders (with estimates, Epic 8), keyboard shortcuts and installing the app, an optional code step if repos were found, done. The model downloads from the first step and its progress shows at the bottom of every step. Nothing indexes until the person continues past the folder step. The wizard never reopens once finished.
2. Status pill in the header (the tray equivalent): ready, model downloading with percent, indexing X of Y, paused, waiting with the reason, offline volume, model missing. Click opens the Index page. Optional browser notifications and a PWA badge when the first pass finishes or an error needs attention.
3. About page: web app version, pinned DigUp commit, model version, and the license notices read from the submodule's Resources/Acknowledgements.txt and scripts/licenses (served read-only, nothing copied into this repo).
4. Update check: an admin-only toggle; once a day the server asks GitHub for the latest DigUp release and shows 'new version available' with notes. It sends nothing about files. Upgrading stays a reviewed submodule bump (Epic 18).
5. Help page 'What it reads and never reads', written from the DigUp README rules (file types, first 30 pages of long PDFs first, 30-second audio windows, video frames per shot, skipped keys and hidden folders, code projects, cloud-only files, Mac-only readers), and a privacy statement for this deployment.
Tests: wizard state machine, pill state mapping from events, about endpoint contents.
```

### Epic 16: Local Companion, optional (P3)

```
Read AGENTS.md. Goal: real local actions (reveal in folder, open with the default app, open at the line in an editor, copy a file to the clipboard) for people who run the browser on the machine that holds or mounts the archive. This is the only epic that adds a new process; write it in Python, keep it under 500 lines, put it in companion/.
1. The companion listens on 127.0.0.1 only, on a random port stored in a local config together with a per-install secret.
2. It never accepts raw paths from the web page. The backend issues a short-lived signed ticket (60 s, single use) containing root id, relative path, action and session id. The companion verifies the ticket with the backend, maps the root id to a local mount path from its own config, then acts: macOS `open -R`, Windows `explorer /select,`, Linux xdg-open on the folder; file-object clipboard copy per platform; editor launch with the user's editor command.
3. Strict Origin allowlist (the web app's origin only), correct CORS and Private Network Access headers, no wildcards.
4. The web UI detects the companion with a fetch to localhost and shows the four actions only when it answers; otherwise it shows 'Copy path' and 'Download'.
5. Installable with pipx; document uninstalling. No auto-start by default.
Tests: ticket expiry and replay, wrong origin, path traversal attempts, a root id unknown to the companion.
```

### Epic 17: Retrieval quality lab (AI/ML) (P2)

```
Read AGENTS.md. You are acting as the ML engineer. We do not change the model; we measure it. Sources: evals/synthetic.json, evals/multilingual.json, evals/code.json, the eval command in Sources/digup/main.swift, Tests/LlamaRuntimeTests/ReferenceVectorTests.swift. Files: new backend/app/quality/*, an admin page, a golden-set folder in this repo (not in the engine submodule).
1. Read the JSON format of evals/*.json and create evals/archive.json for this archive: 50-200 realistic queries with the expected files. Use queries people really type; include the languages this archive actually contains and a few exact-code and name queries.
2. Job type eval: run `digup eval <file> -n 10` against a read-only snapshot copy of the index (never the live one). Store recall@1, @5, @10, MRR and p50 and p95 latency in an eval_runs table and chart them over time on an admin page.
3. Query log (admin toggle, 90-day retention): user, query, mode, kinds, hit count, strong count, top score, timings. Reports: zero-result and low-confidence queries, slowest queries. Add thumbs up and down on results; a thumbs up proposes a golden-set entry for admin review.
4. Model fingerprint: alert when the index's recorded model version differs from the installed model, or when a submodule bump changes the llama.cpp pin. Link to the reference-vector test upstream rather than re-implementing it.
5. Compare runs before and after any engine bump; fail the bump PR if recall drops by more than a configured margin.
6. Record first-pass sizing: run `digup estimate` and `digup speed` on the host and write seconds per kind into docs for the team.
Tests: eval JSON parsing and metric math on fixtures; retention purge; the logging toggle respects privacy.
```

### Epic 18: CI and deployment (P1)

```
Read AGENTS.md. Goal: repeatable checks and a production deployment. Files: .github/workflows/*, compose.yaml, new deploy/.
1. CI: backend unittest; frontend lint, tsc, node tests and next build; docker build of the frontend; a job that fails when backend/engine/DigUp points to a commit different from deploy/ENGINE_PIN unless the PR has the label engine-bump; an optional macOS runner job running the real `digup status` and `digup search` against a tiny prebuilt index fixture.
2. Deployment on an Apple Silicon Mac (recommended, see section 2): launchd plists for the FastAPI backend (uvicorn, one worker) and `next start`; energy settings or caffeinate so the machine does not sleep; Caddy as the TLS reverse proxy with automatic certificates; an env file holding the production variables from Epic 1; log rotation; readiness and liveness endpoints. Remove the container-to-host transport problem described in the README by running both processes on the host.
3. Document a Linux alternative with the Mac-only gaps (screenshot text, legacy .doc, RAW, SVG) and Vulkan GPU notes.
4. Backups: a nightly snapshot of index.sqlite, code.sqlite and auth.sqlite to an encrypted location, a retention policy, and a tested restore runbook.
5. Security checklist in docs: secrets handling, Entra settings, the role matrix, headers, and dependency audits (pip-audit and npm audit) in CI.
Tests: the workflows pass on a clean branch; a dry-run restore completes.
```

### Epic 19: Web-only extras (optional, after parity)

```
Read AGENTS.md. Goal: features the desktop does not have, kept entirely outside the engine. Add one at a time, each with its own migration, role rules, audit entries and tests: saved and recent searches; collections with sharing; tags and notes stored in the auth DB (never in the DigUp index); batch download as a zip with a size cap and an audit row per file; a reviewer queue for the REVIEWER role to confirm or flag results; an audit viewer; per-role GPS redaction; duplicate detection using the existing checksum endpoint; per-user preferences (editor, shortcut, density). Do not add features that change the model or the embeddings.
```

## 8. Running these with Codex, Copilot, Antigravity and other agents

- Give each agent one epic per task, in the order in section 6. Ask for a short plan first, review it, then let it write code.
- The engine is a git submodule. Many cloud agents do not fetch submodules. Start every task with `git submodule update --init --recursive`. If the sandbox blocks it, clone https://github.com/ARahim3/DigUp at commit dc2651ad into backend/engine/DigUp, read-only, so the agent can read the Swift sources the prompts cite.
- Most current agents read AGENTS.md. For GitHub Copilot you can also add .github/copilot-instructions.md that says 'Follow AGENTS.md'. For any tool with its own rules file, keep AGENTS.md as the single source and point to it. If a tool ignores both, paste the master prompt first.
- Reject a PR when `git diff --stat -- backend/engine` is not empty, when a test was deleted or weakened, or when it adds a dependency without the one-line justification.
- Run Epic 7 with extra care: it has the most data-loss risk. Review its guard logic by hand and test it against a copy of the index before it touches the real one.

## 9. What still cannot be 100 percent, and why

- **Global system hotkey.** A web page cannot register one. The in-app Cmd/Ctrl+K palette and an installed PWA are the closest.
- **Finder or Explorer reveal, Quick Look, native drag-out, real file clipboard, open in editor.** These need the Local Companion on the same machine as the files, or an editor URL scheme with path mapping. Without them the app falls back to copy path and download.
- **Mac-only readers** (screenshot text, legacy .doc, RAW, SVG) need a macOS host for the engine.
- **Words marked on a PDF page.** The desktop draws these from engine internals. The web uses pdf.js highlighting, which looks similar but is not the same code.
- **Ranking knobs** (z-gate, word weight) are command-line flags that the search service does not expose, according to your parity doc. The Quality Lab can try them through the `digup search` CLI against a snapshot, but live ranking stays at the engine's defaults.
- **Auto-updater.** Replaced by a reviewed submodule bump plus an optional release notice.
- **Unverified.** I read the code and did not run the engine, the model or either app. Treat every claim here as a hypothesis that each epic's tests must confirm.

## 10. When is parity done?

Every row of docs/DIGUP\_FEATURE\_PARITY.md is one of: Implemented and verified; Equivalent (a documented web substitute for an OS feature); Not present in desktop. No row remains Not implemented or Blocked, `git diff --stat -- backend/engine` is empty, and the Quality Lab shows recall no worse than before the first epic.

## 11. Priority epic: employee face enrolment and person search (do this next)

This supersedes the order in section 6. New order: finish the Epic 1 checks, then F1 to F4, then Epics 2 and 3, then F5 to F8, then the rest. F1 to F4 need only what exists today (roles, the settings folder browser, read-only access to the DigUp index) plus a small worker of their own. F5 to F8 plug into the handle and event work from Epics 2 and 3.

Goal: recognise enrolled IIHS employees in ingested photos and video, so a search can combine what DigUp understands ('workshop on a rooftop') with who is in it ('@Priya Sharma').

### 11.1 Rules that keep DigUp untouched

- Separate service, separate SQLite file (faces.sqlite), separate model files. Nothing writes to DigUp's index, and DigUp's search service, model and CLI protocols are not changed.
- Off by default (IIHS\_FACES\_ENABLED=false). If the face service is off, slow or broken, search behaves exactly as before. Person filters are additive and fail soft with a visible message.
- Resource isolation: a low-priority worker process (nice, two threads) that pauses while DigUp is indexing unless an admin allows overlap, and obeys index hours (Epic 11).
- Never infer age, gender or emotion. No reverse face search from an uploaded photo. No endpoint ever returns an embedding.

### 11.2 Decisions to make before coding

1. **Legal basis and notice.** India's DPDP Rules were notified on 13 November 2025, and most notice and consent duties start applying around mid-May 2027. Section 7 of the Act treats employment purposes as a legitimate use, but purpose, necessity and security still apply, and older SPDI rules may still apply meanwhile. Ask IIHS legal and HR for: a written notice to employees (what is collected, why, who can search, how long it is kept, how to opt out), a consent register, and an offboarding rule. This is not legal advice.
2. **Model licence.** InsightFace's code is MIT, but its pretrained models (buffalo\_l and the others) are for non-commercial research only. OpenCV Zoo's YuNet (detector) and SFace (recogniser) are Apache-2.0; check the LICENSE file in each model folder. Default to YuNet plus SFace behind a FaceModelAdapter interface. Add an ArcFace adapter only if IIHS confirms it may use those weights. Decide by benchmarking both on a labelled set of IIHS photos, because SFace is a smaller 128-dimensional model and may be less accurate.
3. **Unknown faces.** Default is match-only: the embedding of any face that matches no employee is discarded. The cost is a re-scan when a new employee is enrolled. The opt-in alternative keeps encrypted embeddings for a limited time. The archive probably contains community members and children, so do not keep them by default.
4. **Who may search by person,** and an audit row for every person search.

### 11.3 Architecture

```
Settings > People (enrolment) ---> FaceService (backend/app/faces/*)
   scan folder-per-person              faces.sqlite: people, enrollment_images,
                                       media_files, detections, review, audit
DigUp index (read-only) -> file list -> worker: detect -> align -> embed -> match
                                       model adapter: YuNet+SFace (default) / ArcFace (optional)

Search: DigUp hits  intersect  files-with-person   (or person-only gallery, no DigUp call)
```

Data model (faces.sqlite, owned only by the face service, with a migrations table):

- people: id, display\_name, normalized\_name, aliases, status (active, former, opted\_out), source\_folder, consent\_state, consent\_at, notice\_version, opted\_out\_at, created\_at.
- enrollment\_images: id, person\_id, root-relative path, sha256, quality metrics, embedding (encrypted), model\_id, accepted, reason.
- media\_files: id, root\_id, relative\_path, size, mtime\_ns, kind, pipeline\_version, scanned\_at, status, error. Key by path plus size and mtime, not by DigUp's internal ids, which change when it reindexes.
- detections: id, media\_id, frame\_ms (video), normalized bbox, det\_score, quality, person\_id (null if unknown), match\_score, runner\_up\_score, status (auto, review, confirmed, rejected), reviewed\_by, model\_id, embedding (only when the policy allows).
- pipeline\_meta (model name, version, thresholds) and face\_audit (who searched or changed whom, when).
- Never compare embeddings across different model\_id values. A model change means re-embedding.

### 11.4 Enrolment from folders

Folder layout: one subfolder per employee under an enrolment root, with one to three profile photos inside. Example: Staff/Priya Sharma/photo1.jpg.

- Name parsing: Unicode-normalise, trim, accept 'First Last', 'Last, First' and a suffix like 'Name\_\_EMP123' to separate people with the same name. Report collisions instead of guessing.
- Per-photo quality gates: exactly one clear face, minimum face size, sharpness, frontal pose, detector confidence. Flag photos with zero faces or several faces. HEIC and EXIF orientation must work.
- Consistency checks: photos in one folder must resemble each other (catches a wrong photo in a folder); a new person who is too similar to an existing person is flagged as a duplicate or mislabel.
- Preview before applying: a table of Person, photos found, usable photos, issues and face crops, where the admin can exclude a photo, rename, merge or skip a person. Nothing is stored until Apply.
- Re-enrolment and extra photos can be added later. Offboarding marks a person former and starts the purge clock from the retention policy.

### 11.5 Matching rules

- Compare a detected face with every enrolled person's reference embeddings by cosine similarity and take the best score per person.
- Three bands: auto-accept (shown in search), review (shown only in the review queue), reject. Also require a margin between the best and second-best person, so look-alikes go to review.
- Do not copy thresholds from a blog post. Calibrate them on a labelled validation set from this archive, targeting a stated false-match rate for auto-accepted tags, and recalibrate after any model change.
- Video: sample frames (every few seconds and at shot changes), group detections of the same person into short tracks, and require agreement across several frames before auto-accept. Store the timestamp so the viewer opens at that moment, like DigUp does for its matches.
- Skip screenshots by default and detect at a higher resolution for large group photos, because small faces are missed at low resolution. Make both settings.
- Use the DigUp files table (read-only) to choose files: only files DigUp considers searchable and of kind image or video are scanned, so DigUp's skip rules apply for free.

### 11.6 How search combines with DigUp

DigUp's search service has no way to search inside a given list of files, so combine at the web layer.

- **Person only** (no text): a gallery from faces.sqlite, newest first. No DigUp call, fully reliable.
- **Text plus person:** run the normal DigUp search with a larger limit, keep only hits whose file has that person, keep DigUp's order. If too few remain, widen the limit in steps (120, then 500, then 2,000) and show a banner such as 'Showing matches within the top 500 results for this text'.
- **Several people:** AND (all in the photo) or OR (any), plus an exclude option.
- **Typing:** '@' opens a people picker and inserts a chip. The chip is removed from the text sent to DigUp. If the typed text contains an employee's name, suggest the chip instead of applying it silently.
- **Results:** a People facet with counts, small name chips on cards, optional face boxes with names on the preview, and 'Not this person' feedback that rejects the detection.
- If faces are off or down, the chips are hidden and plain search is unchanged.

### 11.7 Ways to make the system better

- **Grow the reference set from confirmed matches only.** One to three profile photos age badly. Add human-confirmed, varied-pose detections to a person's references (cap about ten to twenty). Never add unreviewed matches, because errors would compound.
- **Review queue** for the middle band, ordered by uncertainty, so reviewer time goes where the model is least sure. Rejections become hard negatives for that person.
- **Per-group evaluation.** Report accuracy by gender, age band and skin tone on your validation set, and publish the numbers to reviewers. Face models are known to differ across groups.
- **Abstain on poor faces** (mask, sunglasses, profile, tiny, blurred): lower confidence and send to review.
- **Version everything.** A pipeline\_version and model\_id on every row lets you re-scan only what changed.
- **Optional, opt-in only:** cluster unknown faces to find frequent people who should be enrolled. This needs stored unknown embeddings, so it needs the legal sign-off from 11.2.
- **Performance:** OpenCV Zoo lists YuNet at about 1.5 ms (160x120 input) and SFace at about 9 ms per face on an Intel CPU; real photos need a larger detection size, so measure on your own machine before planning the first pass.

### 11.8 Privacy and security controls

- Encrypt embeddings (and reference crops) at rest with an application key from the environment or the macOS Keychain; faces.sqlite is 0600 and included only in encrypted backups.
- Roles: only admins enrol, edit or delete people; reviewers confirm matches; who may search by person is a setting. Every person search and every change is audited.
- Hard delete of a person removes their reference embeddings, crops and detections. A kill switch disables the feature and purges all biometric data.
- No bulk export, no embeddings in any response, no thumbnails of reference photos without the admin role and Cache-Control: no-store.
- A consent register screen (notice version, date, opt-out) and a retention setting for former employees.

### 11.9 Addition to AGENTS.md

```
9. FACES: Biometric code lives only in backend/app/faces and the People UI. Never return or log embeddings. Never store embeddings of unmatched faces unless the admin retention policy says so. Never add age, gender or emotion inference. Every faces endpoint needs an admin or reviewer role check, CSRF on writes, and an audit row. The feature must be removable by setting IIHS_FACES_ENABLED=false with no effect on DigUp search. Do not change backend/engine/DigUp.
```

### 11.10 Epic prompts

#### F1: Face service foundation (P0)

```
Read AGENTS.md. Goal: the skeleton of the face service, with no recognition logic yet. New: backend/app/faces/ (config.py, adapter.py, db.py, crypto.py, routes.py), migrations for faces.sqlite.
1. Config: IIHS_FACES_ENABLED (default false), IIHS_FACES_DIR for faces.sqlite and model files, thread and priority limits, unknown-face policy (default: discard).
2. FaceModelAdapter interface: detect(image) -> faces with bbox, landmarks, score; embed(aligned_face) -> vector; model_id; embedding_dim. Implement FakeAdapter for tests. Implement YuNetSFaceAdapter using OpenCV (FaceDetectorYN and FaceRecognizerSF), loading ONNX files from IIHS_FACES_DIR; a download command verifies SHA-256 against pinned values stored in the repo. Leave an ArcFace adapter stub that refuses to load unless IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS=true.
3. faces.sqlite with the schema from section 11.3, a migrations table, WAL mode, and 0600 permissions. Encrypt embedding blobs with AES-GCM using a key from IIHS_FACES_KEY or the macOS Keychain; fail closed if the key is missing.
4. Routes are registered only when the feature is enabled; /api/faces/status returns enabled, model id, counts, and never anything else.
Tests: migrations, crypto round trip, wrong key fails, feature-off means no routes and no imports of heavy libraries, adapter contract tests with FakeAdapter.
```

#### F2: Enrolment backend (P0)

```
Read AGENTS.md. Goal: turn a folder-per-person into reviewed enrolments. Depends on F1. Reuse the folder browser in backend/app/settings/routes.py and the path containment rules.
1. POST /api/people/enrollment/preview {root_id, relative_path}: a job that lists subfolders, parses person names (Unicode normalise; 'First Last', 'Last, First', suffix __EMP123 for same-name people), reads up to ten photos per person (jpg, png, webp, heic with pillow-heif, EXIF orientation applied), detects faces, aligns, embeds, and returns per photo: face count, face size, sharpness, pose estimate, detector score, status (ok, no_face, multiple_faces, too_small, blurry, profile) and a small crop id.
2. Consistency checks: intra-person similarity (flag a photo that does not match the others) and cross-person similarity (flag a probable duplicate or mislabel). Thresholds are configuration, not constants in code.
3. POST /api/people/enrollment/apply with the admin's edits (excluded photos, renamed or merged people, skipped people). Store reference embeddings and crops only for accepted photos; record source folder and who applied it; write audit rows; the call is idempotent.
4. Crop images are served only to admins with no-store caching.
5. Never copy the original profile photos; keep only crops and embeddings.
Tests: synthetic images with the FakeAdapter, name parsing table, collision handling, idempotent apply, path traversal attempts.
```

#### F3: Settings > People UI (P0)

```
Read AGENTS.md. Goal: face enrolment inside Settings, beside Folders. Files: frontend/src/components/settings/* (follow settings-shell.tsx), frontend/src/lib/settings-api.ts. Depends on F2.
1. New 'People' tab, visible to admins only and only when /api/faces/status says enabled.
2. Step 1: choose the enrolment root using the existing server-folder browser. Step 2: run the preview job and show a table: person, photos found, usable photos, issues, face crops. Let the admin exclude a photo, rename, merge or skip a person, and show plain-language reasons for each issue. Step 3: Apply, with progress.
3. People list: name, status, number of reference photos, appearances count, last scan; add photos, rename, change status (active, former, opted out), delete with a typed confirmation that states embeddings and detections are removed.
4. A consent panel per person (notice version, date, opt-out) and a short notice text field set by the admin.
5. Accessible, keyboard-friendly, and every destructive action has a confirmation. No face data is cached in the browser beyond the crop images, and those use no-store.
Tests: node tests for the state machine and API client; manual checklist.
```

#### F4: Media scan pipeline (P0)

```
Read AGENTS.md. Goal: find enrolled people in ingested media without touching DigUp. Depends on F1 and F2. New: backend/app/faces/scanner.py, worker.py.
1. File selection: open the DigUp index read-only (mode=ro, check user_version == 5) and select files of kind image and video whose state is done; skip screenshots unless enabled. Key progress by (root_id, relative_path, size, mtime_ns) in media_files; rescan only when the key changes or pipeline_version changes.
2. Worker: a separate low-priority process (nice, limited threads) that pauses while the index owner is busy unless overlap is allowed, obeys index hours when Epic 11 exists, and stops cleanly on request. Resume after restart.
3. Images: decode with EXIF orientation, detect at a configurable size (larger for big group photos), align, embed, match against enrolled references, store detections by band (auto, review) and discard other embeddings according to the unknown-face policy.
4. Video: ffmpeg frame sampling (interval plus scene changes), group detections of one person into short tracks, require several agreeing frames for auto status, store frame_ms.
5. Progress and errors per file with reasons; a status endpoint with counts; a 'rescan this person' and 'rescan everything' action that is a job.
6. Estimate: measure seconds per image on this machine with a short benchmark and show the expected first-pass time.
Tests: FakeAdapter pipeline on synthetic images, resume, changed-file rescan, policy discard, pause while indexing, and a test proving no write ever reaches the DigUp index.
```

#### F5: Person-aware search API (P1)

```
Read AGENTS.md. Goal: combine DigUp search with the faces database. Depends on F4 and Epics 2 and 5. Files: backend/app/api/routes/archive.py, new backend/app/faces/search.py.
1. Extend /search with optional people (ids), people_mode (all or any), exclude_people and text. When people is empty the request path is byte-for-byte the existing one.
2. Person only: return a paged gallery from faces.sqlite, newest first, with kind, date, match band and a media handle per item (Epic 2).
3. Text plus person: run the DigUp search with an enlarged limit, intersect with the person's files by (root, relative path), keep DigUp's order, and widen 120, 500, 2,000 until enough results or the cap; return widened_to and a flag saying the result is limited to the top N of the text search.
4. Facets: counts of people in the current results; per-hit list of recognised people (names only, no scores for non-admins).
5. GET /api/media/{handle}/faces returns boxes (normalized) and person names for the preview overlay.
6. Role gate and audit every person search (who, which people, when). Rate limit. Fail soft: if the face service is down, return normal results plus a notice.
Tests: person-only, widening logic, AND/OR/exclude, audit rows, face service down, and a test that a request without people never touches faces.sqlite.
```

#### F6: Search UI for people (P1)

```
Read AGENTS.md. Goal: use people in search. Depends on F5 and Epic 13. Files: frontend/src/components/archive/*, store/search-store.ts.
1. '@' in the search box opens a people picker with arrow-key selection; selecting inserts a chip that is stored in the URL state and removed from the text sent to DigUp. If the text contains an enrolled name, offer 'Filter to Priya Sharma?' without applying it silently.
2. People facet (with counts) next to the kind chips; AND or ANY toggle; an exclude option.
3. Result cards show small name chips; the preview pane can toggle face boxes with names; show the banner when results are limited to the top N of the text search.
4. 'Not this person' on a result sends feedback that rejects that detection (admins and reviewers only), and the card updates.
5. A person page: gallery of appearances with date and kind filters, and 'open at this moment' for video.
6. Everything is hidden when the feature is disabled, and plain search is unchanged.
Tests: chip parsing and removal from the query, URL round trip, banner logic, hidden-when-disabled.
```

#### F7: Review queue, learning loop and calibration (P1)

```
Read AGENTS.md. Goal: improve accuracy with humans in the loop. Depends on F4 and F5. You are acting as the ML engineer.
1. Review queue API and UI for detections in the review band, ordered by uncertainty; actions confirm, reject, or 'someone else' (choose a person). Record reviewer, time and reason.
2. Gallery expansion: add a confirmed detection's embedding to the person's references only if it is human-confirmed, differs enough in pose or lighting from existing references, and the cap (default 15) is not reached. Never add auto matches.
3. Hard negatives: a rejected detection raises the required score for that person on that face (store the negative embedding encrypted, capped).
4. Calibration job: from a labelled validation set (confirmed and rejected detections plus a small hand-labelled set), compute the score distribution, choose auto-accept and review thresholds for a target false-match rate, store them in pipeline_meta, and show precision and recall by person and by group. Re-run it after any model or pipeline_version change.
5. Fail the calibration job (and block enabling auto-accept) if the validation set is too small.
Tests: expansion rules, negative handling, threshold selection on fixtures, metric math.
```

#### F8: Privacy, retention and governance (P0 before real data)

```
Read AGENTS.md. Goal: make the feature safe to run on real people. Depends on F1 to F3. Do this before enrolling real employees.
1. Consent register: per-person notice version, consent or legal-basis note, dates, opt-out; opted-out people are excluded from matching and their data purged.
2. Retention: settings for former employees (purge after N days) and for review-band detections; a scheduled purge job with an audit row per purge.
3. Kill switch: disable the feature and purge all biometric data with a typed confirmation.
4. Audit viewer for admins: enrolments, edits, deletions, person searches, reviews.
5. Encryption at rest verified by a test; confirm faces.sqlite permissions; add faces.sqlite to the encrypted backup job (Epic 18) and prove restore works.
6. Docs: a short data-protection impact note (purpose, data, retention, access, risks, controls), the employee notice template, and a runbook for erasure requests. Mark clearly that legal review is required.
7. Responses and logs never contain embeddings or similarity scores for non-admins.
Tests: purge removes rows and files, opt-out excludes matching, kill switch, audit completeness, log scrubbing.
```
