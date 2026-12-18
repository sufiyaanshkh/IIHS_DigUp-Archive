# Hosting IIHS Media Archive on Windows + Tailscale Funnel

Target host: Windows workstation (AMD Ryzen 9, 128 GB RAM, NVIDIA RTX 5080).
Clients: IIHS team members on macOS (Safari & Chrome) and Windows.
Public access: **Tailscale Funnel** (free permanent HTTPS URL, zero domain required, zero bandwidth caps).

---

## 1. Export Your Local Data from MacBook (Optional — Migrates Accounts, Roles & Enrolled Faces)

On your MacBook (in the repo folder):
```bash
./scripts/export-migration.sh
```
This creates a private `iihs-migration-bundle.tar.gz` containing:
- `var/auth.sqlite` (your Super Admin account, team users, roles, audit log)
- `var/faces/faces.sqlite` + `var/.local_faces_key` (all enrolled IIHS employees & encrypted reference embeddings)
- `var/faces/models/` (verified InsightFace `buffalo_l` `det_10g.onnx` + `w600k_r50.onnx` ONNX models)

Copy `iihs-migration-bundle.tar.gz` privately to the Windows PC (via USB/SSD or Tailscale Send). **Never commit it to git.**

> **Important:** DigUp's `index.sqlite` stores OS-specific paths (`/Volumes/...` on macOS vs `D:\...` on Windows), so do **not** copy `index.sqlite`. Re-add your Windows media folders in **Settings → Folders** and let the RTX 5080 re-index them automatically.

---

## 2. One-Time Windows Host Setup

1. **Verify GPU & hardware** (PowerShell):
   ```powershell
   Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores
   nvidia-smi
   ```
   Install the latest NVIDIA Studio / Game Ready driver for the RTX 5080.
2. **Disable sleep & hibernation** (Settings → Power & sleep → Never) so the workstation stays online 24/7.
3. **Clone the repo with submodules:**
   ```powershell
   git clone --recurse-submodules -b feat/eod-hostable-build https://github.com/sufiyaanshkh/IIHS_DigUp-Archive.git
   cd IIHS_DigUp-Archive
   ```
4. **Install dependencies & build frontend (once):**
   ```powershell
   cd backend
   python -m venv .venv
   .venv\Scripts\pip install -r requirements.txt
   # Optional (strongly recommended on RTX 5080 for 20-40x faster face scanning):
   .venv\Scripts\pip uninstall -y onnxruntime && .venv\Scripts\pip install onnxruntime-gpu
   cd ..\frontend
   npm ci
   npx next build --webpack
   cd ..
   ```
5. **Import your MacBook migration bundle (if migrating data):**
   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\import-migration.ps1 -BundlePath "C:\path\to\iihs-migration-bundle.tar.gz"
   ```
   *(If starting fresh without migrating, run `powershell -ExecutionPolicy Bypass -File deploy\init-env.ps1` and download InsightFace `buffalo_l` models via `backend\.venv\Scripts\python.exe -m app.faces.models download --profile arcface_l --directory var\faces\models`.)*
6. **Install & enable Tailscale Funnel:**
   - Install Tailscale on Windows, sign in, and enable **Funnel** in your Tailscale Admin Console ACLs.
   - Run `tailscale status` to get your permanent HTTPS hostname: `https://<pc-name>.<tailnet>.ts.net`.
7. **Set your URL in `.env`:**
   - Set `IIHS_PUBLIC_ORIGIN=https://<pc-name>.<tailnet>.ts.net`
   - Set `IIHS_ALLOWED_ORIGINS=https://<pc-name>.<tailnet>.ts.net,http://localhost:3000`
   - Set `IIHS_FACES_ENABLED=true` (when ready for facial recognition)
   - Set `NEXT_PUBLIC_FEEDBACK_URL` to your feedback form URL (optional).
8. **Install portable ExifTool (recommended for video & full camera metadata):**
   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\install-exiftool.ps1
   ```
   *(Optional for photos — see Section 5 below for the automatic Pillow EXIF fallback.)*

---

## 3. Daily 24/7 Operation (Zero Commands Needed)

- **Start:** Double-click `Start-DigUp.bat` (starts backend on `127.0.0.1:8000`, frontend on `127.0.0.1:3000`, checks `/healthz`, and enables `tailscale funnel --bg 3000`).
- **Auto-start after reboot:** Open **Windows Task Scheduler** → Create Task → Trigger: **At startup** → Action: `Start-DigUp.bat` (checked "Run whether user is logged on or not").
- **Nightly backups:** Schedule `Backup-Now.bat` daily at 2:00 AM in Task Scheduler (uses SQLite `.backup()` API, keeps last 7 copies in `backups\`).
- **Stop:** Double-click `Stop-DigUp.bat`.

---

## 4. Manage & Update Remotely from Your MacBook (Anywhere, No Walking Over!)

Because Tailscale is already installed on your Windows workstation and MacBook:

1. **Enable OpenSSH Server on Windows (once, PowerShell as Admin):**
   ```powershell
   Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
   Start-Service sshd
   Set-Service -Name sshd -StartupType Automatic
   ```
2. **Edit & deploy from your MacBook from anywhere:**
   - Make & test changes on your MacBook and `git push`.
   - Deploy to the Windows workstation with a single command over Tailscale SSH:
     ```bash
     ssh <windows-user>@<pc-name>.<tailnet>.ts.net "cd C:\IIHS_DigUp-Archive && Update-DigUp.bat"
     ```
   - `Update-DigUp.bat` automatically backs up databases, stops services, runs `git pull --ff-only`, installs any new deps, rebuilds the frontend, and restarts everything!
   - You can also open the Windows folder directly in **VS Code / Antigravity Remote-SSH** over Tailscale whenever you want to inspect logs or edit live.

---

## 5. Portable ExifTool & Automatic Photo EXIF Fallback

The backend resolves ExifTool in this exact order:
1. `IIHS_EXIFTOOL` environment variable (if explicitly set)
2. `exiftool` on the system `PATH`
3. Portable repo-local `var\tools\exiftool\exiftool.exe` (or `exiftool`)

### Install Portable ExifTool (Zero System Changes)

Run once from the repo folder:
```powershell
powershell -ExecutionPolicy Bypass -File deploy\install-exiftool.ps1
```
- Downloads the official Windows 64-bit ExifTool archive from `exiftool.org`, extracts `exiftool_files\`, and renames `exiftool(-k).exe` to `var\tools\exiftool\exiftool.exe`.
- Completely portable inside `var\tools\exiftool\` (git-ignored) — makes **zero** changes to Windows `PATH`, registry, Start Menu, or Desktop.
- Safe to re-run (idempotent). Pass `-Force` to upgrade/reinstall, or `-Version <x.y>` to pin a release.

### Automatic Pillow EXIF Fallback for Photos

If ExifTool is not installed on the Windows host yet, **image files (JPEG, PNG, TIFF, HEIC via `pillow-heif`) still work automatically** using the built-in Pillow EXIF fallback:
- Extracts camera make/model, lens, aperture, ISO, shutter speed, white balance, exposure compensation, GPS coordinates, capture time (including subseconds and timezone offset), and pixel dimensions with the same allowlisted schema as ExifTool.
- **Videos still require ExifTool** for container metadata (QuickTime / MP4 tags). Installing portable ExifTool via `deploy\install-exiftool.ps1` enables both photo and video metadata cleanly.

---

## 6. Optional Remote Network Drive (SMB) Workflow

When a team member has an external SSD/HDD plugged into their **macOS or Windows laptop** (on the same office LAN or Tailscale tailnet), you can temporarily mount that shared drive inside the host's configured archive root so it appears in the web app for browser-triggered indexing — without walking the drive over to the Windows workstation.

> **Safety first:**
> - Always share the external drive **Read-Only** from the laptop so the host can only read/index media.
> - Always unmount using `deploy\Unmount-NetworkDrive.ps1` before unplugging the drive or sleeping the laptop.
> - **Never** run `Remove-Item -Recurse` or delete `network-drives\<Name>` in File Explorer while a remote share is mounted.

### Step 1: Share the External Drive on the Team Member's Laptop

- **On macOS:**
  1. Open **System Settings → General → Sharing → File Sharing** and turn it on.
  2. Click the `i` button → add the external drive folder under **Shared Folders** and set permissions to **Read Only**.
  3. Click **Options…** and ensure **Share files and folders using SMB** is checked (enable the team account under Windows File Sharing).
  4. Note the laptop's LAN or Tailscale IP (e.g. `100.x.y.z`) and share name (e.g. `FieldDrive`) → `\\100.x.y.z\FieldDrive`.
- **On Windows laptop:**
  1. Right-click the drive or folder → **Properties → Sharing → Advanced Sharing**.
  2. Check **Share this folder**, choose a simple share name (e.g. `FieldDrive`), and keep **Permissions** at **Read** only.
  3. Note the laptop's LAN or Tailscale IP → `\\100.x.y.z\FieldDrive`.

### Step 2: Mount the Share into the Host Archive Root

On the Windows host (either locally or over Tailscale SSH; requires **Administrator PowerShell** or **Windows Developer Mode** enabled for directory symbolic links):
```powershell
powershell -ExecutionPolicy Bypass -File deploy\Mount-NetworkDrive.ps1 `
  -SharePath "\\100.x.y.z\FieldDrive" `
  -Name "FieldDrive-2026" `
  -ArchiveRoot "D:\IIHS-Archive" `
  -Username "teamuser"
```
- Connects a non-persistent SMB session (`net use ... /persistent:no`) and prompts securely for the password (never pass passwords on the command line).
- Validates the remote share is reachable and creates a directory symbolic link at `D:\IIHS-Archive\network-drives\FieldDrive-2026`.

### Step 3: Index from the Browser

Open the IIHS Media Archive web app → **Settings → Indexing** (or wait for the automatic poll) — `network-drives\FieldDrive-2026` appears immediately inside your configured archive root for browser-triggered indexing.

### Step 4: Unmount Safely When Done

Before disconnecting the external drive or sleeping the remote laptop, run:
```powershell
powershell -ExecutionPolicy Bypass -File deploy\Unmount-NetworkDrive.ps1 `
  -Name "FieldDrive-2026" `
  -ArchiveRoot "D:\IIHS-Archive"
```
- Verifies the target is strictly a symbolic link (refuses to touch regular directories), removes **only** the symbolic link non-recursively, and closes the SMB session (`net use ... /delete`).
- **Zero files on the remote drive are modified or deleted.**

---

## 7. Automatic Push-to-Deploy via GitHub Actions Self-Hosted Runner

For Vercel/Render-style automatic deploys on every push to `feat/eod-hostable-build` (plus a manual **Run workflow** button in GitHub Actions), install a GitHub Actions Self-Hosted Runner on the Windows workstation:

1. **Register the runner on Windows (once):**
   - In GitHub, open **Settings → Actions → Runners → New self-hosted runner → Windows (x64)** and follow the download/extract commands into a dedicated folder (e.g. `C:\actions-runner`).
   - Run `.\config.cmd` using the registration token from GitHub and accept the default labels (`self-hosted, Windows, X64`).
2. **Install as a Windows Service (survives reboots):**
   - During `.\config.cmd`, answer **Y** to *"Would you like to run the runner as a service?"* (or run `.\svc.cmd install && .\svc.cmd start` from an Administrator PowerShell).
3. **Optional custom repo path:**
   - By default, `.github/workflows/deploy-windows.yml` deploys into `C:\IIHS_DigUp-Archive` (falling back to `$GITHUB_WORKSPACE` if that path does not exist). If your live clone is elsewhere, set the repository Actions variable `DIGUP_REPO_DIR` under **Settings → Secrets and variables → Actions → Variables**.

> **Security note:** Never trigger self-hosted runner workflows on `pull_request` events from untrusted forks. `.github/workflows/deploy-windows.yml` is intentionally restricted to `push` on `feat/eod-hostable-build` and manual `workflow_dispatch`, with `permissions: contents: read`.
