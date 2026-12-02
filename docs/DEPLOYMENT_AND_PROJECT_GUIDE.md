# IIHS Media Archive — Complete Project Overview & Windows Hosting Guide

This guide documents **everything inside this repository** and gives the exact step-by-step instructions to host **IIHS Media Archive** 24/7 on your Windows workstation (AMD Ryzen 9, 128 GB RAM, NVIDIA RTX 5080) with a permanent HTTPS URL you can share with your team via **Tailscale Funnel**.

---

## 1. What Is in This Project

**IIHS Media Archive** is a secure, multi-user web application wrapped around the pinned **DigUp** multimodal semantic search engine (`backend/engine/DigUp`, kept completely unmodified) plus an isolated, opt-in **InsightFace `buffalo_l`** facial recognition pipeline.

### Key Features Included
- **Multimodal Archive Search (`/archive`):**
  - **Hybrid Search** (semantic visual + text meaning via DigUp's EmbeddingGemma models), **Keyword Search**, and **Hybrid + People** natural-language search (e.g. `"Priya conference"` or `"Priya _ stage"`).
  - Automatic person-name autocomplete in the search bar (no `@` required) plus a one-click **People** picker popover.
  - Toggleable file-kind filters (`Images`, `Videos`, `PDFs`, `Docs`, `Audio`, `Screenshots`).
  - Fast preview thumbnails with disk caching (`preview_cache.py`) and HTTP `ETag` / `304` revalidation.
  - Preview sidebar with accurate aspect-ratio-aligned face bounding boxes, recognized people chips (with confidence `%` for admins), photography/EXIF metadata, video timestamp playback, PDF page viewer, and audio seeking.
- **All Archive Browser (`/all-archive`):**
  - Browse configured archive folders directly by source and subfolder, with DigUp Desktop-style indexed counts and offline-drive badges (`Not connected — Kept for when it's back`).
- **People Directory & Galleries (`/people` & `/people/[personId]`):**
  - Searchable, sortable card grid of all enrolled IIHS employees showing their **profile picture**, **name**, and **image + video counts**.
  - Clicking any employee opens their full appearance gallery (`/people/[personId]`).
- **People Review Queue (`/people/review`):**
  - Borderline face matches (`0.36–0.45` cosine similarity) land here for 1-click **Confirm / Reject / Someone else**. Rejected matches automatically become hard negatives so the scanner won't repeat the mistake.
- **InsightFace `buffalo_l` Facial Recognition Pipeline (`backend/app/faces/`):**
  - Runs InsightFace **`det_10g.onnx`** (SCRFD-10G, `det_size=1024`) + **`w600k_r50.onnx`** (ArcFace ResNet-50, 512-dim embeddings) directly on **ONNX Runtime** — **CUDA GPU accelerated** on RTX 5080, falling back cleanly to CPU.
  - Never loads `genderage.onnx` (no age, gender, or emotion inference).
  - Vectorized NumPy matrix matching with per-person L2-normalized centroids.
  - Supports **both** folder-per-person (`Employees/Priya Nair/1.jpg`) and flat named files (`Employees/Priya Nair.jpg`), RAW/TIFF/HD portraits up to 10 GB, dominant foreground face selection, same-name conflict resolution (**Merge / Rename / Ignore**), persistent watched enrollment folder, crash/reload auto-resume, and a one-click **Reset facial data** button.
  - Long-video scanning keeps the highest-confidence frame per person and skips disconnected external drives automatically (auto-scanning them when reconnected).
  - Completely removable by setting `IIHS_FACES_ENABLED=false` with zero impact on DigUp search.
- **Guarded Indexing & Background Watcher (`backend/app/indexing/`):**
  - Single-writer index lock, preflight checks skipping system/hidden dirs, automatic pre-index SQLite `.backup()` snapshots (keeps last 3), and `> 5%` unexpected deletion rollback guard.
  - Cross-platform `FolderWatcher` detects real file additions/changes and drive reconnects without triggering false loops on OS metadata files.
- **Authentication, Roles & Admin Panel (`/admin`, `/settings`, `/register`):**
  - Roles: `SUPER_ADMIN`, `ADMIN`, `ARCHIVE_OPERATOR`, `REVIEWER`, `EMPLOYEE`.
  - Team members can request an account via **Create an account**; Super Admin approves and assigns their role in `/admin`.
  - Strict origin allowlist (`IIHS_ALLOWED_ORIGINS`, no wildcards), CSRF protection on all mutations, Content-Security-Policy headers, encrypted face embeddings (`AES-GCM`), and paginated audit logs.

### Repository Layout
```text
IIHS_DigUp-Archive/
├── backend/
│   ├── app/
│   │   ├── api/routes/       # Archive search, media preview, auth, admin
│   │   ├── auth/             # SQLite auth DB, sessions, CSRF, RBAC, audit
│   │   ├── engine/           # DigUp JSON-lines adapter + preview disk cache
│   │   ├── faces/            # Isolated InsightFace pipeline (models, adapter, enrollment, scanner, search)
│   │   ├── indexing/         # GuardedIndexOwner + FolderWatcher
│   │   └── settings/         # Archive folder & extension settings
│   ├── engine/DigUp/         # Pinned DigUp engine submodule (NEVER modified)
│   └── tests/                # 253 backend unit & security contract tests
├── frontend/
│   ├── src/app/(protected)/  # /archive, /all-archive, /people, /people/[id], /people/review, /settings, /admin
│   ├── src/components/       # UI components
│   └── tests/                # 52 frontend unit & security tests
├── deploy/
│   ├── .env.example          # Environment configuration template
│   ├── init-env.ps1          # Generates fresh .env + encryption key on Windows
│   └── import-migration.ps1  # Imports MacBook migration bundle on Windows
├── scripts/
│   ├── export-migration.sh   # Exports auth.sqlite, faces.sqlite, key & models from MacBook
│   └── smoke.sh              # End-to-end health & security smoke check
├── Start-DigUp.bat           # 1-click Windows launcher (backend + frontend + Tailscale Funnel)
├── Stop-DigUp.bat            # Cleanly stops backend & frontend on Windows
├── Backup-Now.bat            # Safe SQLite .backup() snapshot (keeps last 7 backups)
├── Update-DigUp.bat          # Pulls git updates, rebuilds & restarts cleanly
└── docs/
    ├── DEPLOYMENT_AND_PROJECT_GUIDE.md  # This guide
    └── HOSTING_WINDOWS.md               # Quick Windows hosting reference
```

---

## 2. Prerequisites on the Windows Workstation

Before cloning, install these on the Windows PC (one-time):

1. **NVIDIA Studio / Game Ready Driver** (latest for RTX 5080) — verify in PowerShell:
   ```powershell
   nvidia-smi
   ```
2. **Git for Windows** (`git --version`)
3. **Python 3.11 or 3.12** (check *"Add python.exe to PATH"* during install) — verify: `python --version`
4. **Node.js 20 LTS** — verify: `node -v` and `npm -v`
5. **FFmpeg** (required for video face recognition) — easiest install via winget:
   ```powershell
   winget install Gyan.FFmpeg
   ```
   Restart PowerShell after installing and verify: `ffmpeg -version`
6. **Tailscale for Windows** — download from https://tailscale.com/download/windows, install, and sign in.
7. **Disable Sleep & Hibernation:**
   - Open **Settings → System → Power & sleep** → set Screen & Sleep to **Never** so the archive stays online 24/7.
8. **DigUp Windows Engine Binary & Embedding Models:**
   - Place your Windows `digup.exe` binary at `backend\engine\DigUp\.build\release\digup.exe` (or set `IIHS_DIGUP_CLI=C:\path\to\digup.exe` in `.env`).
   - Ensure the two DigUp GGUF models (`embeddinggemma-2-Q8_0.gguf` and `mmproj-embeddinggemma-2-Q8_0.gguf`) are in `backend\engine\DigUp\Vendor\models\` (or set `IIHS_DIGUP_MODELS=C:\path\to\models` in `.env`).

---

## 3. Step-by-Step Hosting Setup on Windows

### Step 1 — Copy your migration bundle from MacBook
Copy `iihs-migration-bundle.tar.gz` (already created on your MacBook) privately via USB/SSD or Tailscale Send to your Windows PC — e.g. `C:\Users\<you>\Downloads\iihs-migration-bundle.tar.gz`.

### Step 2 — Clone the repository
Open **PowerShell** and run:
```powershell
cd C:\
git clone --recurse-submodules -b feat/eod-hostable-build https://github.com/sufiyaanshkh/IIHS_DigUp-Archive.git
cd C:\IIHS_DigUp-Archive
```

### Step 3 — Install backend (with RTX 5080 CUDA GPU) & build frontend
```powershell
cd backend
python -m venv .venv
.venv\Scripts\pip install --upgrade pip
.venv\Scripts\pip install -r requirements.txt

# Enable NVIDIA RTX 5080 CUDA acceleration for InsightFace (20-40x faster face scanning):
.venv\Scripts\pip uninstall -y onnxruntime
.venv\Scripts\pip install onnxruntime-gpu

# Verify CUDA provider is detected:
.venv\Scripts\python -c "import onnxruntime as ort; print(ort.get_available_providers())"

cd ..\frontend
npm ci
npx next build --webpack
cd ..
```
*(In the provider check above, seeing `CUDAExecutionProvider` confirms RTX 5080 GPU acceleration is active. If CUDA runtime DLLs are missing, install CUDA 12 / cuDNN or keep CPU fallback — the app automatically falls back to CPU safely.)*

### Step 4 — Import your databases, credentials, enrolled employees & InsightFace models
```powershell
powershell -ExecutionPolicy Bypass -File deploy\import-migration.ps1 -BundlePath "C:\Users\<you>\Downloads\iihs-migration-bundle.tar.gz"
```
This restores:
- `var\auth.sqlite` (your Super Admin email, password, roles, audit log)
- `var\faces\faces.sqlite` + `var\.local_faces_key` (all enrolled people & encrypted 512-dim ArcFace embeddings)
- `var\faces\models\det_10g.onnx` & `w600k_r50.onnx`
- Generates `.env` pre-populated with your matching `IIHS_FACES_KEY`.

*(After confirming everything starts cleanly, delete `iihs-migration-bundle.tar.gz` from Downloads.)*

### Step 5 — Enable Tailscale Funnel & get your permanent team URL
1. In your **Tailscale Admin Console** (https://login.tailscale.com/admin/acls), make sure **HTTPS Certificates** and **Funnel** are enabled for your tailnet.
2. In PowerShell on the Windows PC, run:
   ```powershell
   tailscale status
   ```
   Note your Windows PC's full MagicDNS name, e.g. `iihs-archive.tail12345.ts.net`.
   **Your permanent HTTPS URL to share with the IIHS team is:**
   ```text
   https://<your-pc-name>.<your-tailnet>.ts.net
   ```
3. Open `C:\IIHS_DigUp-Archive\.env` in Notepad and set:
   ```dotenv
   IIHS_ENV=production
   IIHS_PUBLIC_ORIGIN=https://<your-pc-name>.<your-tailnet>.ts.net
   IIHS_ALLOWED_ORIGINS=https://<your-pc-name>.<your-tailnet>.ts.net,http://localhost:3000
   ARCHIVE_API_ORIGIN=http://127.0.0.1:8000
   IIHS_DEMO_REGISTRATION_ALLOWED=1
   IIHS_GUARDED_INDEXING_ENABLED=true
   IIHS_AUTO_INDEX_POLL_SECONDS=60
   IIHS_FACES_ENABLED=true
   IIHS_FACES_MODEL=arcface_l
   IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS=true
   IIHS_FACES_DET_SIZE=1024
   IIHS_FACES_SAME_PERSON_MIN_SIMILARITY=0.36
   IIHS_FACES_AUTO_ACCEPT_THRESHOLD=0.45
   IIHS_FACES_AUTO_ACCEPT_MARGIN=0.06
   IIHS_FACES_MIN_DETECTOR_SCORE=0.40
   IIHS_FACES_MIN_FACE_SIZE=32
   IIHS_FACES_MIN_SHARPNESS=10.0
   ```
   *(If you also placed `digup.exe` or DigUp models in custom folders, add `IIHS_DIGUP_CLI=...` and `IIHS_DIGUP_MODELS=...`.)*

### Step 6 — Start the application & verify your shareable URL
Double-click **`Start-DigUp.bat`** inside `C:\IIHS_DigUp-Archive` (or run `.\Start-DigUp.bat` in PowerShell).

Then verify both local health and your live public HTTPS URL:
```powershell
curl.exe -s http://127.0.0.1:8000/healthz
curl.exe -s http://127.0.0.1:3000/healthz
tailscale funnel status
```
`tailscale funnel status` will print the exact `https://<your-pc-name>.<your-tailnet>.ts.net` URL — open it in a browser on any Mac, Windows PC, or phone to confirm!

---

## 4. First-Time Admin Checklist After Launch

1. Open your Tailscale HTTPS URL and **sign in** with your migrated Super Admin email and password.
2. Go to **Settings → Folders** and add your Windows media archive folders / external drives. Guarded indexing will start automatically.
3. Once indexing finishes, go to **Settings → People**:
   - Confirm your migrated employees appear in the People list (and visit the **People** top tab).
   - Click **Rescan all media** so your RTX 5080 scans the newly indexed Windows media paths with InsightFace `buffalo_l`.
   - *(Optional)* Select your Windows employee photos folder once so the persistent enrollment watcher automatically enrolls new employees whenever you drop their folder/photo in.
4. Share your `https://<your-pc-name>.<your-tailnet>.ts.net` URL with your IIHS team:
   - Team members click **Create an account** on the login page.
   - You approve them and assign their role (`REVIEWER`, `ARCHIVE_OPERATOR`, `ADMIN`, or `EMPLOYEE`) in **`/admin`**.

---

## 5. 24/7 Operation, Backups & Remote Updates from Your MacBook

### Auto-start after reboot / power outage
1. Press `Win + R`, type `taskschd.msc`, press Enter.
2. Click **Create Task…** → Name: `IIHS Media Archive` → check **"Run whether user is logged on or not"**.
3. **Triggers** tab → New → **At startup**.
4. **Actions** tab → New → Program: `C:\IIHS_DigUp-Archive\Start-DigUp.bat`, Start in: `C:\IIHS_DigUp-Archive`.

### Automated nightly database backups
Create a second Task Scheduler task running daily at **2:00 AM**:
- Program: `C:\IIHS_DigUp-Archive\Backup-Now.bat`, Start in: `C:\IIHS_DigUp-Archive`.
- Uses SQLite's online `.backup()` API and retains the last 7 timestamped snapshots in `backups\`.

### Manage & update remotely from your MacBook (anywhere!)
1. Enable Windows OpenSSH Server once (PowerShell as Administrator):
   ```powershell
   Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
   Start-Service sshd
   Set-Service -Name sshd -StartupType Automatic
   ```
2. Whenever you push code changes from your MacBook:
   ```bash
   git push
   ssh <windows-user>@<your-pc-name>.<your-tailnet>.ts.net "cd C:\IIHS_DigUp-Archive && Update-DigUp.bat"
   ```
   `Update-DigUp.bat` automatically backs up databases, stops services, runs `git pull --ff-only`, installs any new dependencies, rebuilds Next.js, and restarts everything.

---

## 6. Quick Troubleshooting

| Symptom | Fix |
|---|---|
| `403 Origin mismatch` on login or settings save | Check that `IIHS_PUBLIC_ORIGIN` and `IIHS_ALLOWED_ORIGINS` in `.env` exactly match the browser's `https://...` URL (no trailing slash, no `*` wildcards). Restart via `Stop-DigUp.bat` then `Start-DigUp.bat`. |
| `Tailscale Funnel` URL not reachable | Run `tailscale funnel status` and ensure Funnel is enabled in your Tailscale Admin Console ACLs (`nodeAttrs` with `funnel`). |
| `DigUp CLI unavailable` | Set `IIHS_DIGUP_CLI=C:\full\path\to\digup.exe` and `IIHS_DIGUP_MODELS=C:\full\path\to\models` in `.env` and restart. |
| Face scan is slow on CPU | Verify `onnxruntime-gpu` is installed in `backend\.venv` and `nvidia-smi` shows your RTX 5080. |
| External drive unplugged | Safe by design — DigUp keeps indexed records (`Kept for when it's back`) and face scanning automatically skips the offline drive, then auto-scans it when plugged back in. |
