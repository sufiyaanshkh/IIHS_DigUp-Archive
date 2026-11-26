from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, Sequence

from app.faces.models import load_manifest, model_paths


class FaceModelUnavailable(RuntimeError):
    """The configured face model cannot be used."""


@dataclass(frozen=True)
class DetectedFace:
    bbox: tuple[float, float, float, float]
    landmarks: tuple[float, ...]
    score: float


class FaceModelAdapter(Protocol):
    model_id: str
    embedding_dim: int

    def detect(self, image: object) -> Sequence[DetectedFace]: ...

    def align_crop(self, image: object, face: DetectedFace) -> object: ...

    def embed(self, aligned_face: object) -> Sequence[float]: ...


class FakeAdapter:
    def __init__(
        self,
        detections: Sequence[DetectedFace] = (),
        embeddings: Sequence[float] | None = None,
    ):
        self.model_id = "fake-test-adapter"
        self.embedding_dim = len(embeddings) if embeddings is not None else 128
        self._detections = tuple(detections)
        self._embeddings = tuple(embeddings) if embeddings is not None else (0.0,) * self.embedding_dim

    def detect(self, image: object) -> Sequence[DetectedFace]:
        return self._detections

    def align_crop(self, image: object, face: DetectedFace) -> object:
        return image

    def embed(self, aligned_face: object) -> Sequence[float]:
        return self._embeddings


class YuNetSFaceAdapter:
    def __init__(self, model_dir: Path, *, confidence_threshold: float = 0.8):
        detector_path, recognizer_path = model_paths(model_dir)
        missing = [path.name for path in (detector_path, recognizer_path) if not path.is_file()]
        if missing:
            raise FaceModelUnavailable("Pinned YuNet/SFace models are not installed")
        try:
            import cv2
            import numpy as np
        except ImportError as exc:
            raise FaceModelUnavailable("OpenCV and NumPy are required for face recognition") from exc

        self._cv2 = cv2
        self._np = np
        manifest = load_manifest()
        try:
            self._detector = cv2.FaceDetectorYN.create(
                str(detector_path), "", (640, 640), confidence_threshold, 0.3, 5000
            )
            self._recognizer = cv2.FaceRecognizerSF.create(str(recognizer_path), "")
        except cv2.error as exc:
            raise FaceModelUnavailable("OpenCV could not load the pinned YuNet/SFace models") from exc
        self.model_id = manifest["model_id"]
        self.embedding_dim = 128

    def detect(self, image: object) -> Sequence[DetectedFace]:
        height, width = image.shape[:2]
        self._detector.setInputSize((width, height))
        _, rows = self._detector.detect(image)
        if rows is None:
            return ()
        return tuple(
            DetectedFace(
                bbox=tuple(float(value) for value in row[:4]),
                landmarks=tuple(float(value) for value in row[4:14]),
                score=float(row[14]),
            )
            for row in rows
        )

    def align_crop(self, image: object, face: DetectedFace) -> object:
        row = self._np.asarray([(*face.bbox, *face.landmarks, face.score)], dtype=self._np.float32)
        return self._recognizer.alignCrop(image, row)

    def embed(self, aligned_face: object) -> Sequence[float]:
        feature = self._recognizer.feature(aligned_face)
        flattened = self._np.asarray(feature, dtype=self._np.float32).reshape(-1)
        if flattened.size != self.embedding_dim:
            raise FaceModelUnavailable("SFace returned an unexpected embedding shape")
        return tuple(float(value) for value in flattened)


class ArcFaceAdapter:
    def __init__(self, *args, **kwargs):
        if os.getenv("IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS", "").strip().lower() not in {
            "1", "true", "yes", "on"
        }:
            raise FaceModelUnavailable(
                "ArcFace weights require explicit approval via IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS"
            )
        raise FaceModelUnavailable("ArcFace model support has not been implemented")
