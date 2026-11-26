from __future__ import annotations

import math
from collections.abc import Sequence


MIN_CALIBRATION_LABELS = 20
MIN_CLASS_LABELS = 5


class CalibrationInsufficientData(ValueError):
    def __init__(self, *, total: int, positives: int, negatives: int):
        self.total = total
        self.positives = positives
        self.negatives = negatives
        super().__init__(
            "Calibration needs at least 20 reviewed detections, including "
            "5 confirmed and 5 rejected examples"
        )


def choose_threshold(samples: Sequence[tuple[float, bool]], target_fmr: float) -> float:
    positives = sum(1 for _, positive in samples if positive)
    negatives = len(samples) - positives
    if (
        len(samples) < MIN_CALIBRATION_LABELS
        or positives < MIN_CLASS_LABELS
        or negatives < MIN_CLASS_LABELS
    ):
        raise CalibrationInsufficientData(
            total=len(samples), positives=positives, negatives=negatives
        )
    if not math.isfinite(target_fmr) or not 0 <= target_fmr <= 0.1:
        raise ValueError("Target false-match rate must be between 0 and 0.1")

    scores = [score for score, _ in samples]
    if any(not math.isfinite(score) or not -1 <= score <= 1 for score in scores):
        raise ValueError("Calibration scores must be finite cosine similarities")
    candidates = sorted(set(scores))
    candidates.append(math.nextafter(candidates[-1], math.inf))
    acceptable = [
        threshold for threshold in candidates
        if sum(1 for score, positive in samples if not positive and score >= threshold)
        / negatives <= target_fmr
    ]
    return min(acceptable)


def classification_metrics(
    samples: Sequence[tuple[float, bool]], threshold: float
) -> dict[str, int | float]:
    true_positive = sum(
        1 for score, positive in samples if positive and score >= threshold
    )
    false_negative = sum(
        1 for score, positive in samples if positive and score < threshold
    )
    false_positive = sum(
        1 for score, positive in samples if not positive and score >= threshold
    )
    true_negative = sum(
        1 for score, positive in samples if not positive and score < threshold
    )
    predicted_positive = true_positive + false_positive
    positive_total = true_positive + false_negative
    negative_total = false_positive + true_negative
    return {
        "true_positive": true_positive,
        "false_positive": false_positive,
        "true_negative": true_negative,
        "false_negative": false_negative,
        "precision": true_positive / predicted_positive if predicted_positive else 0.0,
        "recall": true_positive / positive_total if positive_total else 0.0,
        "false_match_rate": false_positive / negative_total if negative_total else 0.0,
        "positive_count": positive_total,
        "negative_count": negative_total,
    }
