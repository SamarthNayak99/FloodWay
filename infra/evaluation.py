"""Validate the private, event-held-out comparison before a release check."""

import json
import sys
from math import isclose
from pathlib import Path


def validate(report: dict) -> None:
    event_splits: dict[str, str] = {}
    for sample in report["inputs"]:
        event, split = sample["event"], sample["split"]
        if not event or event_splits.setdefault(event, split) != split:
            raise ValueError("An event appears in more than one split")
        if not all(sample[key] for key in ("source", "dry_evidence", "event_evidence")):
            raise ValueError("Missing provenance for a paired sample")
    if set(event_splits.values()) != {"train", "development", "test"}:
        raise ValueError("Expected train, development and held-out event splits")

    baseline, unet = (report[method] for method in ("baseline", "unet"))
    for field in ("valid", "total"):
        if baseline[field] != unet[field]:
            raise ValueError("Methods must score the same held-out coverage")
    if baseline["tp"] + baseline["fn"] != unet["tp"] + unet["fn"]:
        raise ValueError("Methods must score the same number of positives")

    for result in (baseline, unet):
        tp, fp, fn, valid, total = (
            result[key] for key in ("tp", "fp", "fn", "valid", "total")
        )
        if any(
            type(value) is not int or value < 0 for value in (tp, fp, fn, valid, total)
        ):
            raise ValueError("Expected nonnegative integer pixel counts")
        if not 0 < tp + fn < valid <= total or tp + fp + fn > valid:
            raise ValueError("Invalid held-out pixel counts")
        for key, denominator, numerator in (
            ("precision", tp + fp, tp),
            ("recall", tp + fn, tp),
            ("f1", 2 * tp + fp + fn, 2 * tp),
            ("iou", tp + fp + fn, tp),
        ):
            if not isclose(result[key], numerator / denominator if denominator else 0):
                raise ValueError(f"Inconsistent {key}")


def main() -> None:
    if len(sys.argv) != 2 or not sys.argv[1]:
        raise SystemExit("Set FLOODWAY_EVALUATION to the private comparison JSON")
    try:
        validate(json.loads(Path(sys.argv[1]).read_text()))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise SystemExit(f"Invalid evaluation evidence: {exc}") from None
    print("Held-out comparison evidence is internally consistent")


if __name__ == "__main__":
    main()
