import numpy as np
import pytest
from affine import Affine
from rasterio.transform import from_origin

from packages.geo.radar_exposure import exposure


def test_detects_sub_metre_corner_crossing_between_eight_metre_samples():
    grid = np.array([[0, 0], [1, 0]], dtype=np.uint8)
    transform = from_origin(0, 2, 1, 1)
    start, end = (0.5, 1.5), (1.5, 0.49)
    result = exposure(grid, transform, start, end, 100)

    assert result == pytest.approx((100 * (0.5 - 0.5 / 1.01), 0, 0))
    assert 0 < result[0] < 1
    assert exposure(grid, transform, end, start, 100) == result


def test_counts_partial_cells_and_outside_raster_as_unknown():
    grid = np.array([[0, 1, 2, 255]], dtype=np.uint8)
    transform = from_origin(76, 10, 0.01, 0.01)
    # Six pixel widths, with one pixel-width of unknown on each side.
    result = exposure(grid, transform, (75.99, 9.995), (76.05, 9.995), 60)
    assert result == pytest.approx((10, 10, 30))


def test_corner_touch_has_zero_length_and_shared_boundary_is_half_open():
    grid = np.array([[0, 1], [2, 0]], dtype=np.uint8)
    transform = from_origin(0, 2, 1, 1)
    # The line touches the flood and prior cells at their shared corner only.
    assert exposure(grid, transform, (0.5, 1.5), (1.5, 0.5), 30) == (0, 0, 0)
    # The boundary is assigned to the higher column throughout.
    assert exposure(grid, transform, (1, 1.75), (1, 1.25), 20) == (20, 0, 0)


def test_masked_and_unrecognized_values_fail_closed():
    grid = np.ma.array([[1, -1, 7, 2]], mask=[[True, False, False, False]])
    assert exposure(grid, from_origin(0, 1, 1, 1), (0, 0.5), (4, 0.5), 80) == (
        0,
        20,
        60,
    )


def test_off_map_segment_and_input_validation():
    grid = np.zeros((2, 2), dtype=np.uint8)
    transform = from_origin(0, 2, 1, 1)
    assert exposure(grid, transform, (-100, 4), (100, 4), 500) == (0, 0, 500)
    assert exposure(grid, transform, (1, 1), (1, 1), 0) == (0, 0, 0)
    with pytest.raises(ValueError, match="zero-length"):
        exposure(grid, transform, (1, 1), (1, 1), 10)
    with pytest.raises(ValueError, match="north-up"):
        exposure(grid, Affine.rotation(45), (0, 0), (1, 1), 10)
