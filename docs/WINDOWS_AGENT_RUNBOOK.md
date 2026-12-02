# Windows Agent Runbook — Bring IIHS Media Archive Live on RTX 5080

> **Audience:** Antigravity (or another coding agent) running on the target Windows workstation (AMD Ryzen 9, 128 GB RAM, NVIDIA RTX 5080).
> **Goal:** Take a freshly cloned `feat/eod-hostable-build` repo + the user's `iihs-migration-bundle.tar.gz` and bring **IIHS Media Archive** live with CUDA GPU acceleration, migrated accounts/enrolled faces, and a verified permanent HTTPS URL via Tailscale Funnel.

---

## Hard Rules (MUST Obey)

1. **NEVER modify `backend/engine/DigUp`**, model files, `llama.cpp`, or the DigUp index schema (`git diff --stat -- backend/engine` must stay empty).
2. **NEVER print, open, inspect, or log** `.env`, `var/auth.sqlite`, `var/faces/faces.sqlite`, `var/.local_faces_key`, or `var/faces/models/*`. Update `.env` programmatically without echoing secret values (`IIHS_FACES_KEY`).
3. **ALWAYS build Next.js with `--webpack`** (`npx next build --webpack`) — Next.js 16.4.6 + Tailwind 4 Turbopack has a known PostCSS worker crash.
4. **NEVER weaken or delete tests.** Report exact commands run and actual outputs.

---

## Ordered Execution Steps

### Step 1 — Verify Host Prerequisites
Run in PowerShell from the repo root (`C:\IIHS_DigUp-Archive`):
```powershell
git status -sb
nvidia-smi --query-gpu=name,driver_version --format=csv,noheader
python --version
node -v
npm -v
ffmpeg -version | Select-Object -First 1
tailscale version | Select-Object -First 1
```
- If `ffmpeg` is missing: install with `winget install Gyan.FFmpeg` (and refresh PATH).
- If `tailscale` is missing: ask the user to install Tailscale from https://tailscale.com/download/windows and sign in.

### Step 2 — Locate Windows `digup.exe` and EmbeddingGemma Models
Check whether DigUp Desktop (Windows beta) is installed:
```powershell
Get-ChildItem "$env:LOCALAPPDATA","$env:ProgramFiles","$env:ProgramFiles(x86)" -Recurse -Filter "digup.exe" -ErrorAction SilentlyContinue | Select-Object -First 3 FullName
Get-ChildItem "$env:LOCALAPPDATA","$env:APPDATA" -Recurse -Filter "embeddinggemma-2-Q8_0.gguf" -ErrorAction SilentlyContinue | Select-Object -First 3 DirectoryName
```
- If `digup.exe` is NOT found: tell the user to install `DigUp_x.y.z_x64-setup.exe` from https://github.com/ARahim3/DigUp/releases/tag/v0.7.0-beta.3, let it download its models once, and then quit the DigUp Desktop tray app.
- Record the discovered `digup.exe` path (`$DigUpCli`) and models folder (`$DigUpModels`) — you will write them to `.env` in Step 5.
- **Stop DigUp Desktop** if it is currently running so only IIHS Media Archive owns the GPU and indexing.

### Step 3 — Install Backend Dependencies + RTX 5080 CUDA (`onnxruntime-gpu`)
```powershell
cd backend
if (-not (Test-Path ".venv")) { python -m venv .venv }
.venv\Scripts\pip install --upgrade pip
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\pip uninstall -y onnxruntime
.venv\Scripts\pip install onnxruntime-gpu
.venv\Scripts\python -c "import onnxruntime as ort; print(ort.__version__, ort.get_available_providers())"
cd ..
```
- Expected: `CUDAExecutionProvider` appears in the provider list.
- If `onnxruntime-gpu` fails to import due to missing CUDA/cuDNN DLLs, reinstall CPU `onnxruntime` temporarily so the app still runs cleanly and tell the user which CUDA runtime version is needed.

### Step 4 — Import the User's Migration Bundle (Credentials, Roles, Enrolled Faces, `buffalo_l` Models)
Ask the user for the path to `iihs-migration-bundle.tar.gz` (or check `$env:USERPROFILE\Downloads\iihs-migration-bundle.tar.gz`), then run:
```powershell
powershell -ExecutionPolicy Bypass -File deploy\import-migration.ps1 -BundlePath "<PATH_TO_BUNDLE>"
```
- If no bundle is provided (fresh install), run:
  ```powershell
  powershell -ExecutionPolicy Bypass -File deploy\init-env.ps1
  backend\.venv\Scripts\python.exe -m app.faces.models download --profile arcface_l --directory var\faces\models
  ```
- Verify models exist without printing secrets:
  ```powershell
  Test-Path "var\faces\models\det_10g.onnx"
  Test-Path "var\faces\models\w600k_r50.onnx"
  ```
  Both must return `True`. (`genderage.onnx` must NOT exist.)

### Step 5 — Detect Tailscale Hostname & Configure `.env`
Get the machine's Tailscale MagicDNS hostname:
```powershell
$TsDns = (tailscale status --json | ConvertFrom-Json).Self.DNSName.TrimEnd(".")
$PublicUrl = "https://$TsDns"
Write-Host "Detected Tailscale HTTPS URL: $PublicUrl"
```
Update `.env` programmatically (never printing `IIHS_FACES_KEY`) so these exact keys are set:
- `IIHS_ENV=production`
- `IIHS_PUBLIC_ORIGIN=https://<TsDns>`
- `IIHS_ALLOWED_ORIGINS=https://<TsDns>,http://localhost:3000`
- `ARCHIVE_API_ORIGIN=http://127.0.0.1:8000`
- `IIHS_DEMO_REGISTRATION_ALLOWED=1`
- `IIHS_GUARDED_INDEXING_ENABLED=true`
- `IIHS_AUTO_INDEX_POLL_SECONDS=60`
- `IIHS_FACES_ENABLED=true`
- `IIHS_FACES_MODEL=arcface_l`
- `IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS=true`
- `IIHS_FACES_DET_SIZE=1024`
- `IIHS_FACES_SAME_PERSON_MIN_SIMILARITY=0.36`
- `IIHS_FACES_AUTO_ACCEPT_THRESHOLD=0.45`
- `IIHS_FACES_AUTO_ACCEPT_MARGIN=0.06`
- `IIHS_FACES_MIN_DETECTOR_SCORE=0.40`
- `IIHS_FACES_MIN_FACE_SIZE=32`
- `IIHS_FACES_MIN_SHARPNESS=10.0`
- `IIHS_DIGUP_CLI=<discovered digup.exe path>`
- `IIHS_DIGUP_MODELS=<discovered models dir>`

*(If the user asks for local-only mode without Tailscale, set `IIHS_ENV=development`, `IIHS_PUBLIC_ORIGIN=http://localhost:3000`, `IIHS_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000`, and `IIHS_NATIVE_FOLDER_PICKER=1`.)*

### Step 6 — Build Frontend & Run Verification Tests
```powershell
cd frontend
npm ci
npm run lint
npx tsc --noEmit
node --test tests\*.test.mjs
npx next build --webpack
cd ..\backend
.venv\Scripts\python -m unittest discover -s tests
cd ..
git diff --stat -- backend/engine
```
Expected: all tests green, webpack build succeeds, `backend/engine` diff empty.

### Step 7 — Start Services & Verify Live HTTPS URL
Run `.\Start-DigUp.bat`, then verify all 3 endpoints:
```powershell
curl.exe -sS -w "\nHTTP %{http_code}\n" http://127.0.0.1:8000/healthz
curl.exe -sS -w "\nHTTP %{http_code}\n" http://127.0.0.1:3000/healthz
tailscale funnel status
curl.exe -sS -w "\nHTTP %{http_code}\n" "$PublicUrl/healthz"
```
- If `tailscale funnel status` says Funnel is not enabled in the tailnet ACLs, give the user the exact Tailscale Admin Console link (`https://login.tailscale.com/admin/acls`) so they can toggle Funnel on, then re-run `tailscale funnel --bg 3000`.

### Step 8 — Report Final Handoff to the User
Report:
1. Exact verification command results.
2. Whether `CUDAExecutionProvider` (RTX 5080) is active.
3. The **exact shareable HTTPS URL** (`https://<TsDns>`) for the IIHS team.
4. Remind the user to:
   - Log in with their migrated Super Admin credentials
   - Add their Windows archive folders in **Settings → Folders**
   - Click **Rescan all media** in **Settings → People** once indexing finishes
   - Delete the temporary `iihs-migration-bundle.tar.gz` file from Downloads.

---

## Applying Future Updates Pushed from MacBook

Whenever new commits are pushed to `origin/feat/eod-hostable-build`, simply run:
```powershell
.\Update-DigUp.bat
```
It automatically runs `Backup-Now.bat`, stops services, executes `git pull --ff-only`, installs any updated dependencies, rebuilds the frontend with `--webpack`, and restarts the live hosted application.
