#!/usr/bin/env bash
# Double-click on macOS to cleanly stop IIHS Media Archive local services.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
for svc in backend frontend; do
  PID_FILE="$ROOT/var/logs/${svc}.pid"
  if [[ -f "$PID_FILE" ]]; then
    PID="$(cat "$PID_FILE")"
    if kill -0 "$PID" 2>/dev/null; then
      kill "$PID" 2>/dev/null || true
      echo "Stopped ${svc} (PID ${PID})"
    fi
    rm -f "$PID_FILE"
  fi
done
echo "IIHS Media Archive stopped."
