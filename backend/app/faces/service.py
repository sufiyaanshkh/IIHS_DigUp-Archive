from __future__ import annotations

from app.faces.config import FacesConfig
from app.faces.db import initialize, status_counts
from app.faces.models import load_manifest


class FaceService:
    def __init__(self, config: FacesConfig):
        self.config = config
        self.worker_state = "idle"
        self.model_id = load_manifest()["model_id"]
        self.database_path = None

    def initialize(self) -> None:
        self.database_path = initialize(self.config)

    def status(self) -> dict:
        if self.database_path is None:
            raise RuntimeError("Face service has not been initialized")
        return {
            "enabled": True,
            "model_id": self.model_id,
            "counts": status_counts(self.config),
            "worker_state": self.worker_state,
        }
