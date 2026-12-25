from copy import deepcopy

import pytest

from infra.evaluation import validate


def fixture_report():
    scores = {
        "tp": 2,
        "fp": 1,
        "fn": 2,
        "valid": 12,
        "total": 15,
        "precision": 2 / 3,
        "recall": 1 / 2,
        "f1": 4 / 7,
        "iou": 2 / 5,
    }
    return {
        "baseline": scores,
        "unet": deepcopy(scores),
        "inputs": [
            {
                "event": name,
                "split": name,
                "source": "fixture",
                "dry_evidence": "fixture",
                "event_evidence": "fixture",
            }
            for name in ("train", "development", "test")
        ],
    }


def test_evaluation_rejects_shuffled_coverage_and_fabricated_metrics():
    report = fixture_report()
    validate(report)
    report["unet"]["valid"] = 11
    with pytest.raises(ValueError, match="same held-out coverage"):
        validate(report)
    report["unet"]["valid"] = 12
    report["unet"]["f1"] = 0.99
    with pytest.raises(ValueError, match="Inconsistent f1"):
        validate(report)


def test_evaluation_rejects_event_leakage():
    report = fixture_report()
    report["inputs"][2]["event"] = "train"
    with pytest.raises(ValueError, match="more than one split"):
        validate(report)


def test_evaluation_requires_independent_dry_controls():
    report = fixture_report()
    for key in ("baseline", "unet"):
        report[key].update(valid=4, fp=0, precision=1, f1=2 / 3, iou=1 / 2)
    with pytest.raises(ValueError, match="Invalid held-out pixel counts"):
        validate(report)
