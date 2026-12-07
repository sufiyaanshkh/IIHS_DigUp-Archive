#!/usr/bin/env bash
# Double-click on macOS to start IIHS Media Archive locally at http://localhost:3000
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

echo "============================================"
echo "  IIHS Media Archive - Starting Locally"
echo "============================================"

if [[ ! -f ".env" ]]; then
  (
    umask 077
    cp deploy/.env.example .env
    python3 -c '
import base64, os, pathlib
p = pathlib.Path(".env")
text = p.read_text(encoding="utf-8")
text = text.replace("IIHS_ENV=production", "IIHS_ENV=development")
text = text.replace("IIHS_PUBLIC_ORIGIN=https://REPLACE-WITH-YOUR-MACHINE.ts.net", "IIHS_PUBLIC_ORIGIN=http://localhost:3000")
text = text.replace("IIHS_ALLOWED_ORIGINS=https://REPLACE-WITH-YOUR-MACHINE.ts.net,http://localhost:3000", "IIHS_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000")
text = text.replace("IIHS_FACES_ENABLED=false", "IIHS_FACES_ENABLED=true")
key_file = pathlib.Path("var/.local_faces_key")
if key_file.exists():
    key = key_file.read_text(encoding="utf-8").strip()
else:
    key_file.parent.mkdir(parents=True, exist_ok=True)
    key = base64.b64encode(os.urandom(32)).decode()
    key_file.write_text(key, encoding="utf-8")
    os.chmod(key_file, 0o600)
if "IIHS_NATIVE_FOLDER_PICKER=" not in text:
    text += "\nIIHS_NATIVE_FOLDER_PICKER=1\n"
if "IIHS_FACES_KEY=" not in text:
    text += f"IIHS_FACES_KEY={key}\n"
p.write_text(text, encoding="utf-8")
os.chmod(p, 0o600)
'
  )
fi

set -a
# shellcheck disable=SC1091
source ".env"
set +a

export IIHS_NATIVE_FOLDER_PICKER="${IIHS_NATIVE_FOLDER_PICKER:-1}"
export ARCHIVE_API_ORIGIN="${ARCHIVE_API_ORIGIN:-http://127.0.0.1:8000}"

mkdir -p "$ROOT/var/logs"

echo "[1/3] Starting FastAPI backend on 127.0.0.1:8000 ..."
(
  cd "$ROOT/backend"
  exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 >>"$ROOT/var/logs/backend.log" 2>&1
) &
echo $! >"$ROOT/var/logs/backend.pid"

echo "[2/3] Starting Next.js frontend on 127.0.0.1:3000 ..."
(
  cd "$ROOT/frontend"
  exec npm run start -- -H 127.0.0.1 -p 3000 >>"$ROOT/var/logs/frontend.log" 2>&1
) &
echo $! >"$ROOT/var/logs/frontend.pid"

echo "[3/3] Waiting for backend healthz ..."
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8000/healthz >/dev/null 2>&1; then
    echo "Ready! Opening http://localhost:3000 ..."
    open "http://localhost:3000"
    echo "Leave this window open (or run Stop-DigUp.command to stop services)."
    wait
    exit 0
  fi
  sleep 1
done

echo "ERROR: Backend did not become healthy. Check var/logs/backend.log"
exit 1
