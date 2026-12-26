"""Measure retrospective radar classes along a straight WGS84 road segment."""

from math import ceil, floor, fsum, isfinite

import numpy as np
from affine import Affine

FLOOD, PRIOR, UNKNOWN = 1, 2, 255


def _crossings(start: float, end: float, limit: int):
    """Yield segment fractions at pixel boundaries, including the raster edges."""
    if start == end:
        return
    lo, hi = sorted((start, end))
    first = max(0, floor(lo) + 1)
    last = min(limit, ceil(hi) - 1)
    for boundary in range(first, last + 1):
        yield (boundary - start) / (end - start)


def exposure(
    samples: np.ndarray,
    transform: Affine,
    start: tuple[float, float],
    end: tuple[float, float],
    length_m: float,
) -> tuple[float, float, float]:
    """Return potential flood, prior water and unknown lengths in metres.

    Raster classes are clear (0), flood (1), prior water (2), and unknown (all
    other values, masked pixels or locations outside the raster). Every
    positive-length cell crossing counts. Cells use half-open bounds in pixel
    coordinates, so a segment lying along a grid line belongs to the higher
    row or column. A point-only touch contributes no distance.

    Intersections are exact for the straight line in lon/lat grid coordinates.
    Fractions of that line allocate the caller's WGS84 segment length.
    """
    if samples.ndim != 2 or not all(samples.shape):
        raise ValueError("Expected a nonempty two-dimensional radar grid")
    if (
        transform.b != 0
        or transform.d != 0
        or transform.a <= 0
        or transform.e >= 0
        or not all(map(isfinite, transform[:6]))
    ):
        raise ValueError("Expected a north-up WGS84 raster transform")
    if not all(map(isfinite, (*start, *end, length_m))) or length_m < 0:
        raise ValueError("Expected finite coordinates and nonnegative segment length")
    if length_m == 0:
        return 0.0, 0.0, 0.0
    if start == end:
        raise ValueError("A zero-length segment cannot have positive distance")

    # Canonical orientation keeps the result identical on the reverse edge.
    start, end = sorted((start, end))
    inverse = ~transform
    col0, row0 = inverse @ start
    col1, row1 = inverse @ end
    height, width = samples.shape
    breaks = sorted(
        {0.0, 1.0, *_crossings(col0, col1, width), *_crossings(row0, row1, height)}
    )
    flood = []
    prior = []
    unknown = []
    for i, left in enumerate(breaks[:-1]):
        right = breaks[i + 1]
        t = (left + right) / 2
        row = floor(row0 + (row1 - row0) * t)
        col = floor(col0 + (col1 - col0) * t)
        fraction = right - left
        if not (0 <= row < height and 0 <= col < width):
            unknown.append(fraction)
            continue
        value = samples[row, col]
        if np.ma.is_masked(value):
            unknown.append(fraction)
        elif value == FLOOD:
            flood.append(fraction)
        elif value == PRIOR:
            prior.append(fraction)
        elif value != 0:
            unknown.append(fraction)
    return (
        length_m * fsum(flood),
        length_m * fsum(prior),
        length_m * fsum(unknown),
    )
