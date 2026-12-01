#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://localhost:3000}"

echo "[1/3] Checking /healthz ..."
curl -fsS "${BASE_URL}/healthz" | grep -q '"status":"ok"'

echo "[2/3] Checking login page & CSP header ..."
HEADERS="$(curl -fsSI "${BASE_URL}/")"
echo "${HEADERS}" | grep -iq "content-security-policy:"
echo "${HEADERS}" | grep -iq "x-content-type-options: nosniff"

echo "[3/3] Checking backend/engine/DigUp is unmodified ..."
if [ -n "$(git diff --stat -- backend/engine)" ]; then
  echo "ERROR: backend/engine has uncommitted modifications!" >&2
  exit 1
fi

echo "Smoke check PASSED for ${BASE_URL}"
