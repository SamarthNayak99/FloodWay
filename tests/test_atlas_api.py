import json
from hashlib import sha256
from secrets import token_urlsafe

import networkx as nx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from infra.demo import configure_atlas
from packages.geo.atlas_routing import write_network


def region_assets(directory, lon, lat):
    directory.mkdir()
    manifest = {"bounds": [lon, lat, lon + 0.02, lat + 0.02]}

    points = {1: (lon, lat), 2: (lon + 0.01, lat)}
    write_network(nx.DiGraph([(1, 2)]), points, None, directory / "network.json")
    for name in ("roads.geojson", "route.geojson", "optical.png"):
        (directory / name).write_bytes(name.encode())
    if directory.name != "legacy":
        manifest.update(
            id=directory.name,
            name=directory.name.title(),
            state="Assam" if directory.name == "guwahati" else "Kerala",
            operational=False,
            radar="unknown",
            asset_sha256={
                f.name: sha256(f.read_bytes()).hexdigest() for f in directory.iterdir()
            },
        )
        manifest["dataset_version"] = sha256(
            json.dumps(manifest, sort_keys=True).encode()
        ).hexdigest()
    (directory / "manifest.json").write_text(json.dumps(manifest))
    return {"start_lon": lon, "start_lat": lat, "end_lon": lon + 0.01, "end_lat": lat}


def service(monkeypatch):
    token = token_urlsafe(32)
    monkeypatch.setenv("FLOODWAY_TOKENS", json.dumps({"coordinator": token}))
    app = FastAPI()
    configure_atlas(app)
    return TestClient(app), {"Authorization": "Bearer " + token}


def test_region_routing_isolation_and_credentials(tmp_path, monkeypatch):
    monkeypatch.delenv("FLOODWAY_ATLAS_DIR", raising=False)
    monkeypatch.setenv("FLOODWAY_ATLAS_CATALOG", str(tmp_path))
    regions = [
        {"id": "kuttanad", "name": "Kuttanad", "state": "Kerala"},
        {"id": "guwahati", "name": "Guwahati", "state": "Assam"},
    ]
    (tmp_path / "catalog.json").write_text(json.dumps({"regions": regions}))
    south = region_assets(tmp_path / "kuttanad", 76.38, 9.41)
    north = region_assets(tmp_path / "guwahati", 91.71, 26.14)
    (tmp_path / "kuttanad" / "water.png").symlink_to(
        tmp_path / "guwahati" / "manifest.json"
    )
    client, headers = service(monkeypatch)
    assert client.get("/atlas-catalog").json() == {"regions": regions}
    assert client.get("/atlas-data/guwahati/manifest.json").json()["bounds"][0] == 91.71
    for path in (
        "unknown/manifest.json",
        "kuttanad/network.json",
        "kuttanad/water.png",
        "manifest.json",
    ):
        assert client.get("/atlas-data/" + path).status_code == 404

    def route(region, coords, auth=headers):
        return client.get(
            "/atlas-route", params={**coords, "region": region}, headers=auth
        )

    assert route("guwahati", north, {}).status_code == 401
    assert (
        route("guwahati", north, {"Authorization": "Bearer invalid"}).status_code == 401
    )
    assert client.get("/atlas-route", params=north, headers=headers).status_code == 422
    assert route("unknown", south).status_code == 404
    assert route("guwahati", south).status_code == 422
    assert route("kuttanad", north).status_code == 422
    for region, coords in [("guwahati", north), ("kuttanad", south)]:
        data = route(region, coords).json()
        assert data["verified"] is False
        assert data["region"] == region
        manifest = client.get(f"/atlas-data/{region}/manifest.json")
        assert (
            data["dataset_version"]
            == manifest.json()["dataset_version"]
            == manifest.headers["x-dataset-version"]
        )
        png = f"/atlas-data/{region}/optical.png"
        assert client.get(png, params={"v": "stale"}).status_code == 409
        pinned = client.get(png, params={"v": data["dataset_version"]})
        assert pinned.status_code == 200
        assert "immutable" in pinned.headers["cache-control"]
        assert data["origin"] == [coords["start_lon"], coords["start_lat"]]
        assert data["screened"] is None
        assert data["shortest"]["distance_m"] == data["shortest"]["unknown_m"] > 0


def test_legacy_regionless_request(tmp_path, monkeypatch):
    directory = tmp_path / "legacy"
    params = region_assets(directory, 76.38, 9.41)
    monkeypatch.delenv("FLOODWAY_ATLAS_CATALOG", raising=False)
    monkeypatch.setenv("FLOODWAY_ATLAS_DIR", str(directory))
    client, headers = service(monkeypatch)
    assert client.get("/atlas-catalog").status_code == 404
    assert client.get("/atlas-data/manifest.json").status_code == 200
    assert client.get("/atlas-route", params=params, headers=headers).status_code == 200


@pytest.mark.parametrize("key", ["../escape", "/tmp", "bad.path"])
def test_invalid_catalog_entry(tmp_path, monkeypatch, key):
    monkeypatch.setenv("FLOODWAY_ATLAS_CATALOG", str(tmp_path))
    (tmp_path / "catalog.json").write_text(json.dumps({"regions": [{"id": key}]}))
    with pytest.raises(ValueError, match="region"):
        service(monkeypatch)


@pytest.mark.parametrize(
    "target", ["network.json", "optical.png", "roads.geojson", "manifest.json"]
)
def test_pack_is_pinned_until_restart(tmp_path, monkeypatch, target):
    monkeypatch.setenv("FLOODWAY_ATLAS_CATALOG", str(tmp_path))
    entry = {"id": "guwahati", "name": "Guwahati", "state": "Assam"}
    (tmp_path / "catalog.json").write_text(json.dumps({"regions": [entry]}))
    region = tmp_path / "guwahati"
    coords = region_assets(region, 91.71, 26.14)
    client, headers = service(monkeypatch)
    initial = json.loads((region / "manifest.json").read_bytes())
    if target == "manifest.json":
        (region / target).write_text(json.dumps({**initial, "bounds": [0, 0, 1, 1]}))
    else:
        (region / target).write_bytes(b"stale asset")
    route = client.get(
        "/atlas-route", params={**coords, "region": "guwahati"}, headers=headers
    )
    assert route.json()["dataset_version"] == initial["dataset_version"]
    assert client.get("/atlas-data/guwahati/manifest.json").json() == initial
    assert client.get("/atlas-data/guwahati/optical.png").content == b"optical.png"
    with pytest.raises(ValueError, match="asset|version"):
        service(monkeypatch)


def test_pack_rejects_swapped_manifest(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOODWAY_ATLAS_CATALOG", str(tmp_path))
    (tmp_path / "catalog.json").write_text(
        json.dumps(
            {"regions": [{"id": "guwahati", "name": "Guwahati", "state": "Assam"}]}
        )
    )
    region_assets(tmp_path / "kuttanad", 76.38, 9.41)
    (tmp_path / "kuttanad").rename(tmp_path / "guwahati")
    with pytest.raises(ValueError, match="Region"):
        service(monkeypatch)


def pilot(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOODWAY_ATLAS_CATALOG", str(tmp_path))
    key = "guwahati"
    entry = {"id": key, "name": "Guwahati", "state": "Assam"}
    (tmp_path / "catalog.json").write_text(json.dumps({"regions": [entry]}))
    region_assets(tmp_path / key, 91.71, 26.14)


def test_etag_revalidation(tmp_path, monkeypatch):
    pilot(tmp_path, monkeypatch)
    client, _ = service(monkeypatch)
    for name in ("manifest.json", "roads.geojson", "optical.png"):
        url = "/atlas-data/guwahati/" + name
        original = client.get(url)
        tag = original.headers["etag"]
        assert "no-cache" in original.headers["cache-control"]
        for match in (tag, "*", f'"old", W/{tag}'):
            result = client.get(url, headers={"If-None-Match": match})
            assert result.status_code == 304 and not result.content
            assert result.headers["etag"] == tag
        for other in ('"old"', '"x,*,y"'):
            assert client.get(url, headers={"If-None-Match": other}).status_code == 200
        assert (
            client.get(url + "?v=stale", headers={"If-None-Match": tag}).status_code
            == 409
        )


@pytest.mark.parametrize(
    "limit",
    [
        "MAX_CATALOG_BYTES",
        "MAX_MANIFEST_BYTES",
        "MAX_REGIONS",
        "MAX_PACK_BYTES",
        "MAX_TOTAL_BYTES",
        "MAX_ASSET_BYTES",
    ],
)
def test_startup_size_guards(tmp_path, monkeypatch, limit):
    pilot(tmp_path, monkeypatch)
    monkeypatch.setattr("infra.demo." + limit, 0)
    with pytest.raises(ValueError, match="oversized|Oversized|region count"):
        service(monkeypatch)


def test_versioned_route_controls(tmp_path, monkeypatch):
    pilot(tmp_path, monkeypatch)
    client, headers = service(monkeypatch)
    version = client.get("/atlas-data/guwahati/manifest.json").json()["dataset_version"]
    coords = {
        "region": "guwahati",
        "start_lon": 91.7101,
        "start_lat": 26.14,
        "end_lon": 91.72,
        "end_lat": 26.14,
    }

    def route(**values):
        return client.get("/atlas-route", params={**coords, **values}, headers=headers)

    assert route(v="stale", max_snap_m=1).status_code == 409
    for value in (0, 1, 251):
        assert route(max_snap_m=value).status_code == 422
    for value in (-1, 0, 999, "inf", "nan"):
        assert route(max_distance_m=value).status_code == 422
    result = route(v=version, max_snap_m=15, max_distance_m=1010, include_evidence=True)
    assert result.status_code == 200
    path = result.json()["shortest"]
    assert path["segments"][0]["distance_m"] == path["unknown_m"]
    assert result.json()["verified"] is False
