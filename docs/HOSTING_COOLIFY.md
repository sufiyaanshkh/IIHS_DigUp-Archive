# Hosting IIHS Media Archive on Linux with Coolify

> **Platform Scope:** This guide is for **Linux servers and IIHS Data Centre hosts** running Docker + [Coolify](https://coolify.io/).
> If you are hosting on a **Windows desktop or workstation** (for example, an RTX workstation behind Tailscale Funnel), do **not** use Coolify — continue using the native Windows workflow (`Start-DigUp.bat` / `Update-DigUp.bat`) documented in [HOSTING_WINDOWS.md](./HOSTING_WINDOWS.md).

---

## 1. Architecture Overview

`compose.coolify.yaml` deploys a two-container stack with zero changes to the pinned DigUp engine (`backend/engine/DigUp`):

| Service | Container Port | Public Exposure | Role |
| --- | --- | --- | --- |
| `frontend` | `3017` | HTTPS via Coolify Traefik proxy | Next.js 16 production server (`npx next build --webpack`), serves UI and rewrites `/api/*`, `/auth/*`, `/healthz` to `http://backend:8000` |
| `backend` | `8000` | **Internal-only (no host ports)** | FastAPI + Uvicorn (`appuser`, UID `10001`), owns SQLite auth/faces databases and the single DigUp index service |

### Persistent Storage

`backend` mounts three storage targets:

1. **`iihs_var` → `/app/var`** (named Docker volume): stores `auth.sqlite`, `settings.json`, `digup-stage3a/index/`, `faces/` (when enabled), and `cache/previews/`.
2. **`iihs_models` → `/home/appuser/.cache`** (named Docker volume): persists downloaded model files across image rebuilds.
3. **`${IIHS_HOST_ARCHIVE_PATH:-./archive}` → `/data/archive`** (host bind mount): your Linux media archive directory (photos, videos, documents).

### Single-Writer SQLite Rule (`AGENTS.md` Rule 3)

- `backend` **must always run with `replicas: 1`**.
- Both the DigUp index service and SQLite (`auth.sqlite`, `faces.sqlite`) require **exactly one writer**. Never scale `backend` horizontally and never run concurrent rolling `backend` replicas against the same `iihs_var` volume.
- In Coolify, keep container deployment mode on standard recreate (stop-before-start) rather than parallel zero-downtime duplicates for `backend`.

---

## 2. Linux Server Prerequisites

1. **Linux host** (Ubuntu 22.04/24.04 LTS or Debian 12 Bookworm) with Docker Engine and Coolify installed.
2. **DNS record**: Point your chosen hostname (for example, `archive.iihs.co.in`) to the server's IP address so Coolify's Traefik proxy can provision a Let's Encrypt TLS certificate automatically.
3. **Host media directory**: Create or verify your archive media folder on the host (for example `/srv/iihs-archive/media`) and ensure the container user (`appuser`, UID `10001`, GID `10001`) can read it (and write to it if browser uploads are enabled):
   ```bash
   sudo mkdir -p /srv/iihs-archive/media
   sudo chown -R 10001:10001 /srv/iihs-archive/media
   ```
   *(If the archive is an existing read-only NFS/SMB share, ensure UID `10001` or world/group read permissions allow traversal and reading.)*
4. **Optional NVIDIA GPU**: If the Linux server has an NVIDIA GPU and you want GPU-accelerated inference, install the NVIDIA driver and `nvidia-container-toolkit`, then uncomment the `deploy.resources.reservations.devices` block in `compose.coolify.yaml`.

---

## 3. Step-by-Step Deployment in the Coolify UI

1. **Create a new Docker Compose resource:**
   - Open your Coolify dashboard → select your **Project** and **Environment** (e.g., `production`).
   - Click **+ New Resource** → **Git Repository** (Public or Private GitHub App / Deploy Key).
   - Select the repository and target branch.
   - Set **Build Pack** to **Docker Compose**.
   - Set **Docker Compose Location** to `/compose.coolify.yaml`.
   - Under **Advanced / Git Settings**, ensure **Git Submodules** is enabled so `backend/engine/DigUp` is checked out intact.

2. **Configure Domains (Frontend ONLY):**
   - Coolify will list two services: `frontend` and `backend`.
   - On **`frontend`**, set **Domains** to your HTTPS domain with port `3017`, e.g.:
     ```text
     https://archive.iihs.co.in:3017
     ```
   - On **`backend`**, leave **Domains** **empty** — `backend` must stay internal-only.

3. **Configure Environment Variables:**
   - Open the **Environment Variables** tab in Coolify and add variables based on [`deploy/.env.coolify.example`](../deploy/.env.coolify.example).
   - Minimum required values for production:
     - `IIHS_ENV=production`
     - `IIHS_PUBLIC_ORIGIN=https://archive.iihs.co.in`
     - `IIHS_ALLOWED_ORIGINS=https://archive.iihs.co.in`
     - `ARCHIVE_API_ORIGIN=http://backend:8000` *(mark available for both **Build** and **Runtime**)*
     - `IIHS_NATIVE_FOLDER_PICKER=0`
     - `IIHS_TRUSTED_PROXIES=127.0.0.1/32,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`
     - `IIHS_HOST_ARCHIVE_PATH=/srv/iihs-archive/media`
     - `IIHS_FACES_ENABLED=false` *(keep `false` until HR/legal sign-off; if enabling later, also set a 32-byte base64 `IIHS_FACES_KEY` generated via `openssl rand -base64 32`)*
   - Optional build-time variables: `NEXT_PUBLIC_FEEDBACK_URL`, `NEXT_PUBLIC_BUILD_VERSION`.

4. **Configure Large Upload Limits & Proxy Timeouts (Traefik):**
   - `compose.coolify.yaml` defines a Traefik buffering middleware (`iihs-upload-limits`) allowing request bodies up to `2 GiB` (`2147483648` bytes).
   - In Coolify, check the generated router name for `frontend` (under **Configuration → Service Labels**) and attach `iihs-upload-limits@docker` to its `traefik.http.routers.<router-name>.middlewares` label if you upload large video files.
   - For long uploads or large media streaming responses, increase Traefik's timeouts in **Coolify → Servers → Proxy → Dynamic Configuration** (for example, `respondingHeadersTimeout: 300s` and `idleConnTimeout: 300s`).

5. **Deploy:**
   - Click **Deploy**.
   - Coolify builds `backend` and `frontend`, waits for `backend`'s `/healthz` healthcheck to turn `healthy`, and then starts `frontend` and switches Traefik traffic to it.

---

## 4. Migrating Existing `var/` Data to the Persistent Volume

If you are migrating accounts, roles, audit logs, and enrolled face profiles from a MacBook or Windows machine via `iihs-migration-bundle.tar.gz`:

> **Do NOT copy `index.sqlite` across operating systems.** DigUp stores OS-specific paths (`/Volumes/...` on macOS, `D:\...` on Windows, `/data/archive/...` on Linux). Let the Linux `backend` container build a fresh DigUp index from `/data/archive`.

1. **Stop the `backend` container in Coolify** so no process holds an open SQLite handle on `iihs_var`.
2. **Find the exact Docker volume name** created by Coolify (usually `<coolify-stack-id>_iihs_var`):
   ```bash
   docker volume ls | grep iihs_var
   ```
3. **Extract `var/` contents into the volume and set `appuser` (`10001:10001`) ownership:**
   ```bash
   # Replace <STACK>_iihs_var and /path/to/iihs-migration-bundle.tar.gz with your actual values.
   docker run --rm \
     -v <STACK>_iihs_var:/target \
     -v /path/to/iihs-migration-bundle.tar.gz:/bundle.tar.gz:ro \
     debian:bookworm-slim \
     sh -c 'mkdir -p /tmp/import && tar -xzf /bundle.tar.gz -C /tmp/import && cp -a /tmp/import/var/. /target/ && chown -R 10001:10001 /target'
   ```
4. If migrating enrolled faces, copy the base64 encryption key from the bundle (`var/.local_faces_key`) into Coolify's `IIHS_FACES_KEY` secret environment variable (never commit it to git) and set `IIHS_FACES_ENABLED=true`.
5. **Start/Redeploy the stack in Coolify** and trigger indexing of `/data/archive` from **Settings → Folders**.

### Nightly Backups on Linux

Use SQLite's online `.backup` API rather than copying raw `.sqlite` files while the container is running. Example host cron command:

```bash
docker exec <backend-container-name> python3 -c "
import sqlite3, pathlib
dst = pathlib.Path('/app/var/backups'); dst.mkdir(parents=True, exist_ok=True)
for name in ('auth.sqlite',):
    src = pathlib.Path('/app/var') / name
    if src.exists():
        with sqlite3.connect(src) as s, sqlite3.connect(dst / f'{name}.bak') as d:
            s.backup(d)
"
```

---

## 5. Post-Deploy Verification Checklist

Run through these checks after every initial deployment or major upgrade:

- [ ] **Container health:** Both `backend` and `frontend` show `healthy` in Coolify / `docker ps`.
- [ ] **Backend isolation:** `docker ps` confirms `backend` has **no** published host ports (`0.0.0.0:8000` is NOT exposed).
- [ ] **Single writer:** `backend` replica count is strictly `1`.
- [ ] **Health endpoint via proxy:** `curl -fsS https://<your-domain>/healthz` returns `{"status":"ok"}`.
- [ ] **HTTPS & security headers:** Opening `https://<your-domain>` loads the login page over valid TLS with zero CSP console errors and sets `Secure; HttpOnly` session cookies on sign-in.
- [ ] **CSRF & origin validation:** Signing in and saving a setting succeeds (confirming `IIHS_PUBLIC_ORIGIN` and `IIHS_ALLOWED_ORIGINS` match your Coolify domain).
- [ ] **Headless safety:** Native folder picker is disabled (`IIHS_NATIVE_FOLDER_PICKER=0`), and `/data/archive` is readable inside the `backend` container.
- [ ] **Faces feature flag:** If `IIHS_FACES_ENABLED=false`, People/Faces endpoints are absent and DigUp search operates normally; if `true`, enrolled profiles and encryption key load without errors.
- [ ] **Volume persistence:** Restarting the stack in Coolify preserves accounts in `/app/var/auth.sqlite` and settings in `/app/var/settings.json`.
