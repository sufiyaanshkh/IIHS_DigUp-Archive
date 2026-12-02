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
        max_dim = 1280
        scale = 1.0
        detect_image = image
        if max(width, height) > max_dim:
            scale = max_dim / float(max(width, height))
            resized_w = max(1, int(round(width * scale)))
            resized_h = max(1, int(round(height * scale)))
            detect_image = self._cv2.resize(
                image, (resized_w, resized_h), interpolation=self._cv2.INTER_AREA
            )
        det_h, det_w = detect_image.shape[:2]
        self._detector.setInputSize((det_w, det_h))
        _, rows = self._detector.detect(detect_image)
        if rows is None:
            return ()
        inv_scale = 1.0 / scale
        return tuple(
            DetectedFace(
                bbox=tuple(float(value) * inv_scale for value in row[:4]),
                landmarks=tuple(float(value) * inv_scale for value in row[4:14]),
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


def _select_ort_providers(
    available: Sequence[str],
    override: str | None = None,
) -> list[str]:
    mode = (override if override is not None else os.getenv("IIHS_FACES_ORT_PROVIDERS", "")).strip().lower()
    if mode == "cpu":
        return ["CPUExecutionProvider"]
    if mode:
        requested = [item.strip() for item in mode.split(",") if item.strip()]
        matched = [p for p in available if p.lower() in requested]
        if "CPUExecutionProvider" not in matched:
            matched.append("CPUExecutionProvider")
        return matched
    if "CUDAExecutionProvider" in available:
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]
    return ["CPUExecutionProvider"]


class ArcFaceAdapter:
    """SCRFD-10G detector + ArcFace ResNet-50 (512-dim) via ONNX Runtime.

    Requires explicit opt-in via IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS=true because
    InsightFace pretrained weights carry non-commercial research restrictions.
    """

    _ARCFACE_REF_POINTS = (
        (38.2946, 51.6963),
        (73.5318, 51.5014),
        (56.0252, 71.7366),
        (41.5493, 92.3655),
        (70.7299, 92.2041),
    )

    def __init__(
        self,
        model_dir: Path,
        *,
        confidence_threshold: float = 0.4,
        nms_threshold: float = 0.4,
        max_threads: int = 2,
        det_size: int = 1024,
    ):
        if os.getenv("IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS", "").strip().lower() not in {
            "1", "true", "yes", "on"
        }:
            raise FaceModelUnavailable(
                "ArcFace weights require explicit approval via IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS"
            )
        manifest = load_manifest(profile="arcface_l")
        detector_path, recognizer_path = model_paths(model_dir, manifest=manifest)
        missing = [path.name for path in (detector_path, recognizer_path) if not path.is_file()]
        if missing:
            raise FaceModelUnavailable("Pinned SCRFD/ArcFace models are not installed")
        try:
            import cv2
            import numpy as np
            import onnxruntime as ort
        except ImportError as exc:
            raise FaceModelUnavailable(
                "onnxruntime, OpenCV, and NumPy are required for ArcFace models"
            ) from exc

        self._cv2 = cv2
        self._np = np
        self._confidence_threshold = max(0.05, float(confidence_threshold))
        self._nms_threshold = float(nms_threshold)
        self._det_size = max(320, min(1280, int(det_size)))
        self._center_cache: dict[tuple[int, int, int], object] = {}

        options = ort.SessionOptions()
        options.intra_op_num_threads = max(1, int(max_threads))
        options.inter_op_num_threads = 1
        providers = _select_ort_providers(ort.get_available_providers())
        self._det_path = str(detector_path)
        self._rec_path = str(recognizer_path)
        self._ort = ort
        self._ort_options = options
        self._providers = providers
        try:
            self._det_session = ort.InferenceSession(
                self._det_path, sess_options=options, providers=providers
            )
            self._rec_session = ort.InferenceSession(
                self._rec_path, sess_options=options, providers=providers
            )
        except Exception:
            if providers == ["CPUExecutionProvider"]:
                raise FaceModelUnavailable("ONNX Runtime could not load the SCRFD/ArcFace models")
            self._providers = ["CPUExecutionProvider"]
            try:
                self._det_session = ort.InferenceSession(
                    self._det_path, sess_options=options, providers=self._providers
                )
                self._rec_session = ort.InferenceSession(
                    self._rec_path, sess_options=options, providers=self._providers
                )
            except Exception as exc:
                raise FaceModelUnavailable("ONNX Runtime could not load the SCRFD/ArcFace models") from exc

        self._det_input_name = self._det_session.get_inputs()[0].name
        self._det_output_names = [item.name for item in self._det_session.get_outputs()]
        self._rec_input_name = self._rec_session.get_inputs()[0].name
        self._rec_output_names = [item.name for item in self._rec_session.get_outputs()]
        self.model_id = manifest["model_id"]
        self.embedding_dim = 512

    def detect(self, image: object) -> Sequence[DetectedFace]:
        np = self._np
        cv2 = self._cv2
        orig_h, orig_w = image.shape[:2]
        im_ratio = float(orig_h) / float(orig_w)
        if im_ratio > 1.0:
            new_h = self._det_size
            new_w = max(1, int(round(new_h / im_ratio)))
        else:
            new_w = self._det_size
            new_h = max(1, int(round(new_w * im_ratio)))
        det_scale = float(new_h) / float(orig_h)
        resized = cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_AREA if det_scale < 1 else cv2.INTER_LINEAR)
        canvas = np.zeros((self._det_size, self._det_size, 3), dtype=np.uint8)
        canvas[:new_h, :new_w, :] = resized

        blob = cv2.dnn.blobFromImage(
            canvas, 1.0 / 128.0, (self._det_size, self._det_size), (127.5, 127.5, 127.5), swapRB=True
        )
        try:
            outputs = self._det_session.run(self._det_output_names, {self._det_input_name: blob})
        except Exception:
            if self._providers == ["CPUExecutionProvider"]:
                raise
            self._providers = ["CPUExecutionProvider"]
            self._det_session = self._ort.InferenceSession(
                self._det_path, sess_options=self._ort_options, providers=self._providers
            )
            outputs = self._det_session.run(self._det_output_names, {self._det_input_name: blob})
        fmc = 3
        strides = (8, 16, 32)
        num_anchors = 2

        scores_list = []
        bboxes_list = []
        kpss_list = []
        for idx, stride in enumerate(strides):
            scores = outputs[idx].reshape(-1)
            bbox_preds = outputs[idx + fmc] * stride
            kps_preds = outputs[idx + fmc * 2] * stride
            feat_h = self._det_size // stride
            feat_w = self._det_size // stride
            key = (feat_h, feat_w, stride)
            anchor_centers = self._center_cache.get(key)
            if anchor_centers is None:
                grid_y, grid_x = np.mgrid[:feat_h, :feat_w]
                centers = np.stack((grid_x, grid_y), axis=-1).astype(np.float32)
                centers = (centers * stride).reshape((-1, 2))
                anchor_centers = np.stack([centers] * num_anchors, axis=1).reshape((-1, 2))
                self._center_cache[key] = anchor_centers

            pos_inds = np.where(scores >= self._confidence_threshold)[0]
            if pos_inds.size == 0:
                continue
            pos_scores = scores[pos_inds]
            pos_centers = anchor_centers[pos_inds]
            pos_bboxes = bbox_preds.reshape((-1, 4))[pos_inds]
            x1 = pos_centers[:, 0] - pos_bboxes[:, 0]
            y1 = pos_centers[:, 1] - pos_bboxes[:, 1]
            x2 = pos_centers[:, 0] + pos_bboxes[:, 2]
            y2 = pos_centers[:, 1] + pos_bboxes[:, 3]
            bboxes = np.stack((x1, y1, x2, y2), axis=-1)

            pos_kps = kps_preds.reshape((-1, 10))[pos_inds]
            kps = np.empty_like(pos_kps)
            for k in range(5):
                kps[:, k * 2] = pos_centers[:, 0] + pos_kps[:, k * 2]
                kps[:, k * 2 + 1] = pos_centers[:, 1] + pos_kps[:, k * 2 + 1]

            scores_list.append(pos_scores)
            bboxes_list.append(bboxes)
            kpss_list.append(kps)

        if not scores_list:
            return ()
        all_scores = np.concatenate(scores_list, axis=0)
        all_bboxes = np.concatenate(bboxes_list, axis=0) / det_scale
        all_kpss = np.concatenate(kpss_list, axis=0) / det_scale

        order = all_scores.argsort()[::-1]
        keep: list[int] = []
        while order.size > 0:
            i = int(order[0])
            keep.append(i)
            if order.size == 1:
                break
            rest = order[1:]
            xx1 = np.maximum(all_bboxes[i, 0], all_bboxes[rest, 0])
            yy1 = np.maximum(all_bboxes[i, 1], all_bboxes[rest, 1])
            xx2 = np.minimum(all_bboxes[i, 2], all_bboxes[rest, 2])
            yy2 = np.minimum(all_bboxes[i, 3], all_bboxes[rest, 3])
            w = np.maximum(0.0, xx2 - xx1 + 1.0)
            h = np.maximum(0.0, yy2 - yy1 + 1.0)
            inter = w * h
            area_i = (all_bboxes[i, 2] - all_bboxes[i, 0] + 1.0) * (all_bboxes[i, 3] - all_bboxes[i, 1] + 1.0)
            area_r = (all_bboxes[rest, 2] - all_bboxes[rest, 0] + 1.0) * (all_bboxes[rest, 3] - all_bboxes[rest, 1] + 1.0)
            iou = inter / np.maximum(1e-6, area_i + area_r - inter)
            order = rest[iou <= self._nms_threshold]

        results = []
        for idx in keep:
            x1, y1, x2, y2 = all_bboxes[idx]
            results.append(
                DetectedFace(
                    bbox=(float(x1), float(y1), float(max(0.0, x2 - x1)), float(max(0.0, y2 - y1))),
                    landmarks=tuple(float(v) for v in all_kpss[idx]),
                    score=float(all_scores[idx]),
                )
            )
        return tuple(results)

    def align_crop(self, image: object, face: DetectedFace) -> object:
        np = self._np
        cv2 = self._cv2
        src = np.asarray(face.landmarks, dtype=np.float32).reshape((5, 2))
        dst = np.asarray(self._ARCFACE_REF_POINTS, dtype=np.float32)
        matrix, _ = cv2.estimateAffinePartial2D(src, dst, method=cv2.LMEDS)
        if matrix is None:
            x, y, w, h = face.bbox
            ih, iw = image.shape[:2]
            left, top = max(0, int(x)), max(0, int(y))
            right, bottom = min(iw, int(x + w)), min(ih, int(y + h))
            crop = image[top:bottom, left:right]
            return cv2.resize(crop, (112, 112), interpolation=cv2.INTER_LINEAR)
        return cv2.warpAffine(image, matrix, (112, 112), borderValue=0.0)

    def embed(self, aligned_face: object) -> Sequence[float]:
        np = self._np
        cv2 = self._cv2
        blob = cv2.dnn.blobFromImage(
            aligned_face, 1.0 / 127.5, (112, 112), (127.5, 127.5, 127.5), swapRB=True
        )
        feature = self._rec_session.run(self._rec_output_names, {self._rec_input_name: blob})[0]
        vec = np.asarray(feature, dtype=np.float32).reshape(-1)
        if vec.size != self.embedding_dim:
            raise FaceModelUnavailable("ArcFace returned an unexpected embedding shape")
        norm = float(np.linalg.norm(vec))
        if norm > 0.0:
            vec = vec / norm
        return tuple(float(v) for v in vec)


def create_adapter(config) -> FaceModelAdapter:
    if getattr(config, "model_profile", "yunet_sface") == "arcface_l":
        return ArcFaceAdapter(
            config.model_dir,
            confidence_threshold=max(0.35, config.detector_floor_score),
            max_threads=config.max_threads,
            det_size=getattr(config, "det_size", 1024),
        )
    return YuNetSFaceAdapter(
        config.model_dir,
        confidence_threshold=config.detector_floor_score,
    )
