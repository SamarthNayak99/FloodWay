import gzip
import json
from hashlib import sha256
from pathlib import Path

import httpx
import pytest

from packages.geo import india_sources as sources

BBOX = "91.68,26.12,91.725,26.16"
RAW = b'{"elements":[]}'


def road_item(raw=RAW):
    return {
        "bbox": BBOX,
        "source": f"https://api.openstreetmap.org/api/0.6/map.json?bbox={BBOX}",
        "license": "ODbL 1.0",
        "attribution": "OpenStreetMap contributors",
        "sha256": sha256(raw).hexdigest(),
    }


def response_client(body, *, status=200, headers=None):
    return httpx.Client(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(
                status, headers=headers, stream=httpx.ByteStream(body)
            )
        )
    )


def reject_network(_):
    pytest.fail("Retained cache verification should not open a network connection")


def test_pinned_sources_have_allowed_urls():
    registry = json.loads(sources.REGISTRY.read_text())
    for region in registry["regions"]:
        if region["id"] in sources.SUPPORTED_REGIONS:
            sources.validate_url("optical.tif", region["optical"])
            for item in region["roads"]:
                sources.validate_url("a.osm", item)


def test_gzip_snapshot_is_verified_before_atomic_cache_write(tmp_path):
    path = tmp_path / "a.osm"
    compressed = gzip.compress(RAW)
    with response_client(compressed, headers={"Content-Encoding": "gzip"}) as client:
        assert (
            sources.cache_item(client, path, road_item(), offline=False) == "downloaded"
        )
    assert path.read_bytes() == compressed
    assert list(tmp_path.iterdir()) == [path]
    with httpx.Client(transport=httpx.MockTransport(reject_network)) as client:
        assert sources.cache_item(client, path, road_item(), offline=False) == "reused"
        assert sources.cache_item(client, path, road_item(), offline=True) == "reused"


def test_mutable_osm_mismatch_never_publishes_a_cache_entry(tmp_path):
    path = tmp_path / "a.osm"
    with (
        response_client(b'{"elements":[1]}') as client,
        pytest.raises(ValueError, match="approved snapshot"),
    ):
        sources.cache_item(client, path, road_item(), offline=False)
    assert list(tmp_path.iterdir()) == []
    path.write_bytes(b"retained but corrupt")
    with (
        httpx.Client(transport=httpx.MockTransport(reject_network)) as client,
        pytest.raises(ValueError, match="approved snapshot"),
    ):
        sources.cache_item(client, path, road_item(), offline=False)
    assert path.read_bytes() == b"retained but corrupt"


def test_redirect_is_not_followed(tmp_path):
    path = tmp_path / "a.osm"
    requests = []

    def redirect(request):
        requests.append(request.url.host)
        return httpx.Response(
            302, headers={"Location": "https://unexpected.example/source"}
        )

    with (
        httpx.Client(
            transport=httpx.MockTransport(redirect), follow_redirects=True
        ) as client,
        pytest.raises(httpx.HTTPStatusError, match="302"),
    ):
        sources.cache_item(client, path, road_item(), offline=False)
    assert requests == ["api.openstreetmap.org"]
    assert not path.exists()


@pytest.mark.parametrize(
    "source",
    [
        "https://api.openstreetmap.org.example/api/0.6/map.json",
        "http://api.openstreetmap.org/api/0.6/map.json",
        "https://account@api.openstreetmap.org/api/0.6/map.json",
        "https://api.openstreetmap.org/api/0.6/node/123",
    ],
)
def test_disallowed_sources_fail_before_fetch(tmp_path, source):
    path = tmp_path / "a.osm"
    with (
        httpx.Client(transport=httpx.MockTransport(reject_network)) as client,
        pytest.raises(ValueError, match="expected"),
    ):
        sources.cache_item(
            client,
            path,
            {**road_item(), "source": f"{source}?bbox={BBOX}"},
            offline=False,
        )
    assert not path.exists()


def test_byte_budgets_cover_raw_and_decoded_payload(tmp_path, monkeypatch):
    path = tmp_path / "a.osm"
    monkeypatch.setattr(sources, "MAX_SOURCE_BYTES", 100)
    with (
        response_client(b"x" * 101) as client,
        pytest.raises(ValueError, match="source exceeds"),
    ):
        sources.cache_item(client, path, road_item(), offline=False)
    with (
        response_client(gzip.compress(b"x" * 1000)) as client,
        pytest.raises(ValueError, match="decompressed source"),
    ):
        sources.cache_item(client, path, road_item(), offline=False)
    assert not path.exists()


def test_invalid_gzip_and_expired_transfer_leave_no_files(tmp_path, monkeypatch):
    path = tmp_path / "a.osm"
    with (
        response_client(b"\x1f\x8binvalid") as client,
        pytest.raises(ValueError, match="invalid gzip"),
    ):
        sources.cache_item(client, path, road_item(), offline=False)
    ticks = iter((0, sources.SOURCE_TIMEOUT_SECONDS + 1))
    monkeypatch.setattr(sources, "monotonic", lambda: next(ticks))
    with (
        response_client(RAW) as client,
        pytest.raises(ValueError, match="timed out"),
    ):
        sources.cache_item(client, path, road_item(), offline=False)
    assert not path.exists()


def test_missing_offline_cache_and_symlinks_do_not_fetch(tmp_path):
    path = tmp_path / "a.osm"
    with (
        httpx.Client(transport=httpx.MockTransport(reject_network)) as client,
        pytest.raises(ValueError, match="offline cache"),
    ):
        sources.cache_item(client, path, road_item(), offline=True)
        path.symlink_to(Path(tmp_path / "unrelated"))
        with pytest.raises(ValueError, match="symlinks"):
            sources.cache_item(client, path, road_item(), offline=False)
