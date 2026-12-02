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
