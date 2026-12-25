import numpy as np
import pytest
import rasterio

from packages.earth.radar import fixture, screen


def test_screen():
    a = np.full((4, 4), -10.0)
    b = a - 10
    p = np.zeros_like(a)
    b[0, 0] = np.nan
    p[0, 1] = 1
    p[0, 2] = np.nan
    assert screen(a, b, p)[0].tolist() == [255, 2, 255, 1]
    assert screen(a, a - 2, np.zeros_like(a)).max() == 0
    with pytest.raises(ValueError):
        screen(a, b.T[:2], p)


def test_geotiff(tmp_path):
    path = tmp_path / "candidate.tif"
    fixture(path)
    with rasterio.open(path) as dataset:
        assert dataset.crs.to_epsg() == 4326
        assert dataset.nodata == 255
        assert set(np.unique(dataset.read(1))) == {0, 1, 2, 255}
        assert "fictional-event" in dataset.tags()["provenance"]
