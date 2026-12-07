# DigUp Web

A browser-based implementation of DigUp.

## Architecture

- frontend: Next.js, React and TypeScript
- backend: Python FastAPI
- engine: Original DigUp Swift engine
- AI: EmbeddingGemma 2 through llama.cpp
- database: SQLite and FTS5

## Development

See docs/architecture for system design.

Backend regression tests use disposable data: `cd backend && .venv/bin/python -m unittest discover -s tests -p 'test_*.py'`. The archive API integration test uses the original SearchService with a synthetic index for keyword search and image rendering; it mocks semantic inference and video-frame rendering. Those mocks do not verify the model or native video decoder.

## Search and playback

- Search the archive in Keyword or Hybrid mode. Hybrid reports when DigUp did not use meaning search.
- The existing file-kind filters use DigUp's original search `kinds` parameter before the result limit. Filter counts describe the first unfiltered matches up to the selected limit, not whole-index totals. A result card's tooltip and accessible label expose its original DigUp ranking score.
- The UI offers limits of 20, 50 and 100 results; the API accepts 1–100. DigUp's SearchService does not expose a semantic-only search mode or configurable ranking weights.
- Archive operators and administrators can select Code search or use the `code:` prefix to search configured code roots in DigUp's separate code index. Adding a folder does not start indexing.
- Audio and video results can be played when the browser supports their format. Playback uses authenticated, session-bound result handles and supports byte ranges; unsupported formats can be downloaded.
- PDF previews support page navigation. Video frames and audio/video playback support navigation to a time in seconds; previews use the original DigUp render operation and playback remains browser-format dependent.
- Result excerpts come from DigUp and can be expanded. Full segment text is not exposed: DigUp's `text` operation accepts a segment ID but does not identify its file, so an ID reused during indexing cannot be safely authorized against an existing result handle. DigUp's `summaries` operation describes indexing roots, not document summaries.
- Guarded web-initiated indexing is controlled by `IIHS_GUARDED_INDEXING_ENABLED` (default `false` in standalone backend runs; enabled in `compose.coolify.yaml`). When enabled, the web-owned `IndexService` acquires an exclusive single-owner lock, runs a readability preflight check across configured roots, takes a SQLite snapshot backup before syncing, and coordinates `SearchService` reload. Optional automatic polling is configured via `IIHS_AUTO_INDEX_POLL_SECONDS`. When disabled, web-initiated sync remains blocked. Coordinate any external desktop indexer separately: the web adapter does not control an independently running desktop app.
- Removing an archive or code root asks for confirmation. Search visibility changes immediately and orphaned exclusions are removed; source files are not deleted.
- Operators can request SearchService `prewarm` and `reload` from the engine controls. Prewarm reports the encoder state (including unavailable); reload is blocked while a web-owned indexing job is active and refreshes web search results. Coordinate external index owners separately: the web app cannot detect or control desktop indexing. Starting SearchService can create or migrate index files and recreate its preview cache.
- In the result grid, arrow keys move selection across and between visible rows. Escape clears a focused search field; composition and modified keystrokes are left to the browser. Native desktop shortcuts, Finder reveal, file copying and Quick Look are not available through the web adapter.

## Native integration and safety limitations

- On macOS, the original desktop [Engine](backend/engine/DigUp/Sources/DigUpApp/Engine.swift) owns [FolderWatcher](backend/engine/DigUp/Sources/DigUpApp/FolderWatcher.swift) (CoreServices FSEvents) and sends `sync` to its [IndexService](backend/engine/DigUp/Sources/digup/IndexService.swift). The Windows/Linux [shell](backend/engine/DigUp/shell/src-tauri/src/main.rs) owns its [native watcher](backend/engine/DigUp/shell/src-tauri/src/watcher.rs) and helper. IndexService accepts sync, stop and backfill commands on its owner's stdin; this is not an external desktop-watcher control interface. A safe integration needs an explicitly supported host-side ownership/control boundary, complete-crawl reporting and reconciliation safety, plus search reload coordination. The web app starts no replacement watcher.
- [SearchService](backend/engine/DigUp/Sources/digup/SearchService.swift) `text` returns text by segment ID alone. Segment IDs can be reused, so a session-bound result handle cannot safely establish that the text still belongs to the authorized file. SearchService `summaries` describes roots, not document summaries; neither unsupported operation is fabricated.
- macOS Vision, PDFKit, AVFoundation, Metal, Finder/Quick Look and native folder selection need host-native frameworks, permissions and lifecycle. Existing host-side rendering, playback and opt-in native picker are exposed only through their authenticated web routes; Finder reveal and Quick Look are not exposed. The native picker requires a verified local client and OS permission.

## Running locally and containers

- **macOS workstation**: Double-click or run `Start-DigUp.command` to bootstrap `.env` (if absent) and start the local FastAPI backend (`127.0.0.1:8000`) and Next.js frontend (`127.0.0.1:3000`).
- **Windows workstation**: Run `Start-DigUp.bat` for native Windows startup (see `docs/HOSTING_WINDOWS.md`).
- **Linux / Coolify Docker Compose**: Use `compose.coolify.yaml`, which builds both `backend/Dockerfile` (internal-only FastAPI + DigUp engine, single replica to preserve the single-writer SQLite rule) and `frontend/Dockerfile` (Next.js proxy for `/api/*`, `/auth/*`, and `/healthz`). Mount the archive directory via `IIHS_HOST_ARCHIVE_PATH` and configure secrets and `IIHS_PUBLIC_ORIGIN` in the deployment environment.
