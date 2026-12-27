"""Populate a private cache from the pinned optical-only pilot source catalog."""

import argparse
import gzip
import json
import os
import re
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import monotonic
from urllib.parse import parse_qs, urlsplit
from zlib import error as ZlibError

import httpx

from packages.earth.manifest import MANIFEST

REGISTRY = MANIFEST.with_name("india.json")
SUPPORTED_REGIONS = ("guwahati", "chennai")
MAX_SOURCE_BYTES = 20_000_000
SOURCE_TIMEOUT_SECONDS = 30
IO_TIMEOUT_SECONDS = 10
OPTICAL_PREFIX = "/api/data/v1/item/crop/"


def validate_url(filename: str, item: dict) -> str:
    """Accept only catalog-pinned crops and small OSM map requests."""
    if not all(
        item.get(k) for k in ("source", "license", "attribution")
    ) or not re.fullmatch("[a-f0-9]{64}", item.get("sha256", "")):
        raise ValueError(f"{filename}: incomplete pinned source metadata")
    source = item["source"]
    url = urlsplit(source)
    if url.scheme != "https" or url.fragment:
        raise ValueError(f"{filename}: expected an approved HTTPS source URL")
    query = parse_qs(url.query, strict_parsing=True)
    if filename == "optical.tif":
        if (
            url.netloc != "planetarycomputer.microsoft.com"
            or not url.path.startswith(OPTICAL_PREFIX)
            or not url.path.endswith(".tif")
            or not item.get("product_id")
            or query
            != {
                "collection": ["sentinel-2-l2a"],
                "item": [item["product_id"]],
                "assets": ["visual"],
            }
        ):
            raise ValueError(
                f"{filename}: expected a pinned Planetary Computer visual crop"
            )
        bbox = url.path.removeprefix(OPTICAL_PREFIX).removesuffix(".tif")
    else:
        if (
            url.netloc != "api.openstreetmap.org"
            or url.path != "/api/0.6/map.json"
            or query != {"bbox": [item.get("bbox")]}
        ):
            raise ValueError(f"{filename}: expected a pinned OpenStreetMap map request")
        bbox = item["bbox"]
    try:
        west, south, east, north = map(float, bbox.split(","))
    except ValueError as exc:
        raise ValueError(f"{filename}: invalid source extent") from exc
    if not (
        -180 <= west < east <= 180
        and -90 <= south < north <= 90
        and east - west <= 0.11
        and north - south <= 0.11
    ):
        raise ValueError(f"{filename}: source extent is outside the pilot size limit")
    return source


def verify(raw: bytes, digest: str, filename: str) -> None:
    """Pin the decoded bytes used by the pack builder, including gzip sources."""
    if len(raw) > MAX_SOURCE_BYTES:
        raise ValueError(f"{filename}: source exceeds the byte limit")
    if raw.startswith(b"\x1f\x8b"):
        try:
            with gzip.GzipFile(fileobj=BytesIO(raw)) as stream:
                raw = stream.read(MAX_SOURCE_BYTES + 1)
        except (OSError, EOFError, ZlibError) as exc:
            raise ValueError(f"{filename}: invalid gzip source") from exc
        if len(raw) > MAX_SOURCE_BYTES:
            raise ValueError(f"{filename}: decompressed source exceeds the byte limit")
    if sha256(raw).hexdigest() != digest:
        raise ValueError(
            f"{filename}: source checksum differs from the approved snapshot. "
            "Use a retained verified copy or review a new dataset version."
        )


def download(client: httpx.Client, url: str, filename: str) -> bytes:
    end = monotonic() + SOURCE_TIMEOUT_SECONDS
    with client.stream(
        "GET",
        url,
        follow_redirects=False,
        headers={
            "Accept-Encoding": "gzip, identity",
            "User-Agent": "FloodWayAtlas/1.0 (+https://github.com/SamarthNayak99/FloodWay)",
        },
        timeout=IO_TIMEOUT_SECONDS,
    ) as response:
        # Reject redirects without connecting to the redirect target.
        response.raise_for_status()
        declared = response.headers.get("Content-Length")
        if declared is not None and int(declared) > MAX_SOURCE_BYTES:
            raise ValueError(f"{filename}: source exceeds the byte limit")
        raw = bytearray()
        for chunk in response.iter_raw():
            if monotonic() > end:
                raise ValueError(f"{filename}: source transfer timed out")
            if len(raw) + len(chunk) > MAX_SOURCE_BYTES:
                raise ValueError(f"{filename}: source exceeds the byte limit")
            raw.extend(chunk)
        if monotonic() > end:
            raise ValueError(f"{filename}: source transfer timed out")
    return bytes(raw)


def cache_item(
    client: httpx.Client, destination: Path, item: dict, *, offline: bool
) -> str:
    filename = destination.name
    url = validate_url(filename, item)
    if destination.is_symlink():
        raise ValueError(f"{filename}: cache entries cannot be symlinks")
    if destination.exists():
        with destination.open("rb") as stream:
            verify(stream.read(MAX_SOURCE_BYTES + 1), item["sha256"], filename)
        return "reused"
    if offline:
        raise ValueError(f"{filename}: missing from the offline cache")
    raw = download(client, url, filename)
    verify(raw, item["sha256"], filename)
    # Publish the complete file atomically. Never replace a retained local snapshot.
    with NamedTemporaryFile(dir=destination.parent) as stream:
        stream.write(raw)
        stream.flush()
        os.link(stream.name, destination)
    return "downloaded"


def populate(cache: Path, names: list[str], *, offline: bool = False) -> list[str]:
    registry = json.loads(REGISTRY.read_text())
    if registry.get("version") != 1:
        raise ValueError("Unsupported India source registry version")
    regions = {entry["id"]: entry for entry in registry["regions"]}
    outcomes = []
    with httpx.Client() as client:
        for name in dict.fromkeys(names):
            if (
                name not in SUPPORTED_REGIONS
                or name not in regions
                or regions[name]["radar"] != "unknown"
            ):
                raise ValueError("Select a supported optical-only pilot")
            region = regions[name]
            folder = cache / name
            if folder.is_symlink():
                raise ValueError("Region cache directories cannot be symlinks")
            folder.mkdir(parents=True, exist_ok=True)
            sources = [("optical.tif", region["optical"])]
            sources.extend(
                (f"{letter}.osm", item)
                for letter, item in zip("abcd", region["roads"], strict=True)
            )
            for filename, item in sources:
                result = cache_item(client, folder / filename, item, offline=offline)
                outcomes.append(f"{name}/{filename} {result}")
    return outcomes


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("regions", nargs="+", choices=SUPPORTED_REGIONS)
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Verify retained sources without network access",
    )
    args = parser.parse_args()
    try:
        for msg in populate(args.cache, args.regions, offline=args.offline):
            print(msg)
    except httpx.HTTPStatusError as exc:
        raise SystemExit(
            f"Source server returned HTTP {exc.response.status_code}"
        ) from None
    except httpx.RequestError:
        raise SystemExit(
            "Source transfer failed. Check connectivity or use a retained verified cache."
        ) from None
    except (OSError, ValueError) as exc:
        raise SystemExit(str(exc)) from None


if __name__ == "__main__":
    main()
