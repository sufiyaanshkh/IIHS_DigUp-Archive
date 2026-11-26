from __future__ import annotations

import argparse
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

from app.core.engine_config import EngineSettings
from app.faces.adapter import FaceModelUnavailable, YuNetSFaceAdapter
from app.faces.config import FacesConfig
from app.faces.scanner import (
    _read_control,
    _scan_state,
    _write_scan_state,
    scan_index,
    set_worker_priority,
)


def _arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the isolated DigUp face media scanner")
    parser.add_argument("--index-dir", required=True)
    parser.add_argument("--root", action="append", default=[])
    parser.add_argument("--exclude", action="append", default=[])
    parser.add_argument("--exclude-ext", action="append", default=[])
    parser.add_argument("--control-file", required=True)
    parser.add_argument("--parent-pid", required=True, type=int)
    parser.add_argument("--job-id", required=True)
    parser.add_argument("--person-id")
    parser.add_argument("--rescan-all", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = _arguments()
    config = FacesConfig.from_env()
    settings = replace(
        EngineSettings.from_env(),
        index_dir=Path(args.index_dir),
        roots=tuple(Path(root) for root in args.root),
        excluded_folders=tuple(Path(path) for path in args.exclude),
        excluded_extensions=tuple(args.exclude_ext),
    )
    try:
        priority_lowered = set_worker_priority(config)
        adapter = YuNetSFaceAdapter(
            config.model_dir,
            confidence_threshold=config.detector_floor_score,
        )
    except FaceModelUnavailable as exc:
        state = _scan_state(config)
        state.update({
            "state": "failed",
            "message": str(exc),
            "errors": int(state.get("errors", 0)) + 1,
            "finished_at": datetime.now(timezone.utc).isoformat(),
        })
        _write_scan_state(config, state)
        raise
    control_file = Path(args.control_file)
    scan_index(
        config=config,
        settings=settings,
        adapter=adapter,
        control_path=control_file,
        parent_pid=args.parent_pid,
        job_id=args.job_id,
        person_id=args.person_id,
        rescan_all=args.rescan_all,
        priority_lowered=priority_lowered,
        pause_requested=lambda: _read_control(control_file).get("pause") is True,
    )


if __name__ == "__main__":
    main()
