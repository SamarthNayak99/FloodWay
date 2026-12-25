"""CPU comparison on externally annotated and co-registered VV pairs (dB)."""

import argparse
import hashlib
import json
import platform
from datetime import date
from pathlib import Path
from time import perf_counter

import numpy as np

from packages.earth.radar import screen


def load(manifest):
    entries = json.loads(manifest.read_text())
    groups = {key: [] for key in ("train", "development", "test")}
    seen = {}
    hashes = set()
    for row in entries:
        event = row["event"]
        group = row["split"]
        if not event or group not in groups or seen.setdefault(event, group) != group:
            raise ValueError("Split whole events before sampling")
        if (
            not row.get("dry_evidence")
            or not row.get("event_evidence")
            or not row.get("source")
        ):
            raise ValueError("Independent dry and event annotations required")
        if date.fromisoformat(row["reference_date"]) >= date.fromisoformat(
            row["event_date"]
        ):
            raise ValueError("Reference must precede event")
        path = manifest.parent / row["file"]
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest != row["sha256"] or digest in hashes:
            raise ValueError("Duplicate or changed input")
        hashes.add(digest)
        with np.load(path, allow_pickle=False) as data:
            values = [
                data[k]
                for k in (
                    "reference",
                    "event",
                    "dry_before",
                    "wet_after",
                    "permanent",
                    "valid",
                )
            ]
        a, b, dry, wet, prior, valid = values
        if a.ndim != 2 or min(a.shape) < 4 or any(x.shape != a.shape for x in values):
            raise ValueError("Use aligned image pairs")
        pair = hashlib.sha256()
        for channel in (a, b):
            pair.update(channel.astype("<f4").tobytes())
        if pair.hexdigest() in hashes:
            raise ValueError("Duplicate VV pair")
        hashes.add(pair.hexdigest())
        mask = (
            (valid == 1)
            & np.isfinite(a)
            & np.isfinite(b)
            & (dry == 1)
            & np.isin(wet, [0, 1])
            & (prior == 0)
        )
        groups[group].append(
            (
                np.where((valid == 1) & np.isfinite(a), a, np.nan),
                np.where((valid == 1) & np.isfinite(b), b, np.nan),
                wet == 1,
                mask,
            )
        )
    for split, rows in groups.items():
        if not all(
            any(np.any((y == label) & mask) for _, _, y, mask in rows)
            for label in (True, False)
        ):
            raise ValueError(f"{split} requires confirmed inundation and dry pixels")
    return groups, entries


def scores(samples, predictions):
    tp = fp = fn = used = total = 0
    for (_, _, truth, mask), pred in zip(samples, predictions, strict=True):
        tp += int(np.sum(mask & pred & truth))
        fp += int(np.sum(mask & pred & ~truth))
        fn += int(np.sum(mask & ~pred & truth))
        used += int(mask.sum())
        total += mask.size
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "valid": used,
        "total": total,
        "precision": tp / max(1, tp + fp),
        "recall": tp / max(1, tp + fn),
        "f1": 2 * tp / max(1, 2 * tp + fp + fn),
        "iou": tp / max(1, tp + fp + fn),
    }


def unet():
    import torch
    from torch import nn

    def block(i, o):
        return nn.Sequential(
            nn.Conv2d(i, o, 3, padding=1),
            nn.ReLU(),
            nn.Conv2d(o, o, 3, padding=1),
            nn.ReLU(),
        )

    class UNet(nn.Module):
        def __init__(self):
            super().__init__()
            self.encoder = block(2, 8)
            self.middle = block(8, 16)
            self.decoder = nn.Sequential(block(24, 8), nn.Conv2d(8, 1, 1))

        def forward(self, x):
            skip = self.encoder(x)
            latent = self.middle(nn.functional.max_pool2d(skip, 2))
            up = nn.functional.interpolate(
                latent, size=skip.shape[-2:], mode="bilinear", align_corners=False
            )
            return self.decoder(torch.cat([skip, up], dim=1))

    return UNet()


def compare(manifest, checkpoint, epochs=6):
    groups, entries = load(manifest)
    import torch

    if epochs < 1:
        raise ValueError("Training required")
    start = perf_counter()
    torch.set_num_threads(2)
    torch.manual_seed(2018)
    model = unet()
    optimizer = torch.optim.Adam(model.parameters(), lr=0.003)

    def logits(sample):
        x = np.stack(sample[:2]).astype("float32")
        return model(torch.from_numpy(np.nan_to_num((x + 15) / 10))[None])[0, 0]

    def probabilities(split):
        with torch.no_grad():
            return [logits(sample).sigmoid().numpy() for sample in groups[split]]

    def baseline(split, t, d):
        return scores(
            groups[split],
            [screen(a, b, np.zeros_like(a), t, d) == 1 for a, b, _, _ in groups[split]],
        )

    train = groups["train"]
    positives = sum((y & m).sum() for _, _, y, m in train)
    weight = torch.tensor(float(sum(m.sum() for *_, m in train) / positives - 1))
    criterion = torch.nn.BCEWithLogitsLoss(pos_weight=weight)
    best = -1
    for epoch in range(epochs):
        model.train()
        for sample in train:
            _, _, y, m = sample
            if not m.any():
                continue
            optimizer.zero_grad()
            loss = criterion(logits(sample)[m], torch.from_numpy(y[m]).float())
            loss.backward()
            optimizer.step()
        model.eval()
        dev = probabilities("development")
        for cutoff in (0.3, 0.5, 0.7):
            value = scores(groups["development"], [x >= cutoff for x in dev])["f1"]
            if value > best:
                best = value
                choice = (epoch + 1, cutoff)
                torch.save(model.state_dict(), checkpoint)
    model.load_state_dict(torch.load(checkpoint, map_location="cpu", weights_only=True))
    threshold, drop = max(
        ((t, d) for t in (-18, -16, -14) for d in (2, 3, 4)),
        key=lambda pair: baseline("development", *pair)["f1"],
    )
    return {
        "inputs": entries,
        "seed": 2018,
        "cpu": platform.machine(),
        "threads": 2,
        "torch": str(torch.__version__),
        "epoch": choice[0],
        "cutoff": choice[1],
        "threshold_db": threshold,
        "drop_db": drop,
        "baseline": baseline("test", threshold, drop),
        "unet": scores(groups["test"], [x >= choice[1] for x in probabilities("test")]),
        "seconds": perf_counter() - start,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    parser.add_argument("checkpoint", type=Path)
    args = parser.parse_args()
    print(json.dumps(compare(args.manifest, args.checkpoint), indent=2))
