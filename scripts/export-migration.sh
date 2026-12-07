#!/usr/bin/env bash
# Safely export local auth.sqlite, faces.sqlite, face encryption key, and downloaded face models
# into a single private archive for migrating to the Windows workstation.
# NEVER commit the generated archive to git!
set -euo pipefail
umask 077

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_FILE="${1:-${ROOT_DIR}/iihs-migration-bundle.tar.gz}"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "${STAGE_DIR}"' EXIT

mkdir -p "${STAGE_DIR}/var/faces"

echo "[1/3] Backing up SQLite databases safely via SQLite .backup() API..."
"${ROOT_DIR}/backend/.venv/bin/python" - "${ROOT_DIR}" "${STAGE_DIR}" <<'PY'
import pathlib, sqlite3, sys

root = pathlib.Path(sys.argv[1])
stage = pathlib.Path(sys.argv[2])

def safe_backup(src: pathlib.Path, dst: pathlib.Path) -> None:
    if not src.is_file():
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    sc = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    dc = sqlite3.connect(dst)
    try:
        sc.backup(dc)
    finally:
        dc.close()
        sc.close()
    print(f"  Backed up {src.relative_to(root)}")

safe_backup(root / "var" / "auth.sqlite", stage / "var" / "auth.sqlite")
safe_backup(root / "var" / "faces" / "faces.sqlite", stage / "var" / "faces" / "faces.sqlite")
PY

echo "[2/3] Including face encryption key and verified face models (if present)..."
if [ -f "${ROOT_DIR}/var/.local_faces_key" ]; then
  cp "${ROOT_DIR}/var/.local_faces_key" "${STAGE_DIR}/var/.local_faces_key"
fi
if [ -d "${ROOT_DIR}/var/faces/models" ]; then
  cp -R "${ROOT_DIR}/var/faces/models" "${STAGE_DIR}/var/faces/models"
fi

echo "[3/3] Creating migration archive: ${OUT_FILE}"
tar -czf "${OUT_FILE}" -C "${STAGE_DIR}" var
chmod 600 "${OUT_FILE}"
echo "Done! Copy ${OUT_FILE} privately (USB/SSD/Tailscale) to your Windows PC and run deploy\\import-migration.ps1."
echo "Note: DigUp index.sqlite stores OS-specific file paths, so re-index your Windows media folders on the Windows PC."
