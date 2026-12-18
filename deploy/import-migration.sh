#!/usr/bin/env bash
# Import a shared iihs-migration-bundle.tar.gz onto a team member's MacBook for local use.
set -euo pipefail
umask 077

if [[ $# -lt 1 ]]; then
  echo "Usage: ./deploy/import-migration.sh /path/to/iihs-migration-bundle.tar.gz"
  exit 1
fi

BUNDLE="$1"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ ! -f "$BUNDLE" ]]; then
  echo "Migration bundle not found: $BUNDLE" >&2
  exit 1
fi

echo "[1/3] Validating and extracting shared accounts, enrolled employees, encryption key, and InsightFace models ..."
TAR_ENTRIES="$(tar -tzf "$BUNDLE")"
while IFS= read -r entry; do
  [[ -z "$entry" ]] && continue
  normalized="${entry#./}"
  case "$entry" in
    /*|*\\*)
      echo "ERROR: Refusing unsafe archive entry: $entry" >&2
      exit 1
      ;;
  esac
  case "/$normalized/" in
    */../*)
      echo "ERROR: Refusing path traversal archive entry: $entry" >&2
      exit 1
      ;;
  esac
  if [[ "$normalized" != "var" && "$normalized" != var/* ]]; then
    echo "ERROR: Refusing archive entry outside var/: $entry" >&2
    exit 1
  fi
done <<< "$TAR_ENTRIES"
tar -xzf "$BUNDLE" -C "$ROOT"

echo "[2/3] Configuring local .env (localhost:3000 + native Finder picker + InsightFace buffalo_l) ..."
cp -n deploy/.env.example .env || true
python3 -c '
import os, pathlib
p = pathlib.Path(".env")
text = p.read_text(encoding="utf-8")
replacements = {
    "IIHS_ENV=": "IIHS_ENV=development",
    "IIHS_PUBLIC_ORIGIN=": "IIHS_PUBLIC_ORIGIN=http://localhost:3000",
    "IIHS_ALLOWED_ORIGINS=": "IIHS_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000",
    "IIHS_FACES_ENABLED=": "IIHS_FACES_ENABLED=true",
    "IIHS_FACES_MODEL=": "IIHS_FACES_MODEL=arcface_l",
    "IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS=": "IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS=true",
}
lines = text.splitlines()
seen = set()
out = []
for line in lines:
    matched = False
    for prefix, val in replacements.items():
        if line.startswith(prefix):
            out.append(val)
            seen.add(prefix)
            matched = True
            break
    if not matched and not line.startswith("IIHS_FACES_KEY=") and not line.startswith("IIHS_NATIVE_FOLDER_PICKER="):
        out.append(line)
for prefix, val in replacements.items():
    if prefix not in seen:
        out.append(val)
out.append("IIHS_NATIVE_FOLDER_PICKER=1")
key_file = pathlib.Path("var/.local_faces_key")
if key_file.exists():
    out.append(f"IIHS_FACES_KEY={key_file.read_text(encoding=\"utf-8\").strip()}")
p.write_text("\n".join(out) + "\n", encoding="utf-8")
os.chmod(p, 0o600)
'

for secret_file in ".env" "var/.local_faces_key" "var/auth.sqlite" "var/faces/faces.sqlite"; do
  if [[ -f "$secret_file" ]]; then
    chmod 600 "$secret_file"
  fi
done

echo "[3/3] Done! Double-click Start-DigUp.command to launch at http://localhost:3000."
echo "      Add your own local folders in Settings -> Folders to start local indexing."
