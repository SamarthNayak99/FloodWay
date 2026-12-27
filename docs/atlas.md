# Historical atlas

The Atlas tab is optional and read-only. It lets a coordinator compare imagery and inspect road geometry without changing any drill, dispatch, stock or incident records. All map assets come from the local demo server. The console can run with both atlas environment variables unset. If a configured catalog fails startup validation, the server logs a warning and starts without atlas endpoints.

## Try the offline comparison

Run the commands from the repository root after setting up the demo database, `DATABASE_URL` and `FLOODWAY_TOKENS`. Install dependencies and build the console with `make setup frontend` once. The following steps use only checked-in synthetic data and installed dependencies.

```sh
unset FLOODWAY_ATLAS_CATALOG
pack=$(mktemp -d)
.venv/bin/python -m packages.geo.atlas --fixture "$pack"
FLOODWAY_ATLAS_DIR="$pack" make demo
```

Open the local console at `http://127.0.0.1:8000`, sign in and select **Atlas**. Move the comparison slider with the arrow keys and toggle roads and candidate water independently. The source grids are 10 × 10 cells. Enlarging them for display adds no detail. All roads are fictional and the pack has no routing graph. Missing observations and prior water remain distinct from candidate water. The comparison verifies image and road checksums before display.

Use an empty output directory for every new single-area pack. Restart the demo when changing packs. Keep caches, derived imagery and road graphs outside the repository.

## Prepare historical Kuttanad layers

Use archived sources only when their terms permit the intended use. The generator works offline and rejects missing files or changed input hashes. For a local working directory `$HOME/floodway-atlas`, prepare the following inputs.

| Directory | Contents | Source metadata |
| --- | --- | --- |
| `radar/` | `2018-07-28-vv.tif`, `2018-08-21-vv.tif`, `jrc2017.tif` | `data/manifests/retrospective.json` |
| `cache/kuttanad/` | `a.osm` through `d.osm` in the listed order, plain or gzip-compressed OSM map JSON | `data/manifests/india.json`, Kuttanad roads |
| `cache/kuttanad/` | Optional `optical.tif` crop captured 29 January 2018 | Same registry, Kuttanad optical record |

If authorized to download the radar and prior-water files, run `.venv/bin/python -m packages.earth.acquire "$HOME/floodway-atlas/radar"`. This explicit step fetches missing inputs and produces a retrospective raster. The pack generator independently recomputes that raster from the pinned inputs.

Merge the four road tiles. The merge checks decoded content hashes, tile bounds and duplicate elements before writing `merged.json` and `provenance.json`.

```sh
.venv/bin/python - <<'PY'
import json
from pathlib import Path
from packages.geo.india_atlas import REGISTRY, merge

root = Path.home() / "floodway-atlas"
regions = json.loads(REGISTRY.read_text())["regions"]
study = next(region for region in regions if region["id"] == "kuttanad")
work = root / "merged"
work.mkdir()
merge(root / "cache/kuttanad", work, study["roads"])
PY

root="$HOME/floodway-atlas"
.venv/bin/python -m packages.geo.atlas "$root/radar" "$root/merged" "$root/pack" \
  --optical "$root/cache/kuttanad/optical.tif"
unset FLOODWAY_ATLAS_CATALOG
FLOODWAY_ATLAS_DIR="$root/pack" make demo
```

Omit the entire `--optical` option if the crop is unavailable. Display layers use Web Mercator. Radar screening uses aligned native grids with a 3 × 3 mean, event VV at or below −16 dB and a drop of at least 3 dB. The two radar acquisition dates are 28 July and 21 August 2018. Their original availability times are unknown, and the 2017 JRC prior-water product became available in 2019. Treat the comparison as retrospective. Retain all source records, attribution and license information when moving a pack.

## Build the regional catalog

The registry pins a complete, reviewed Kuttanad pack by asset hash. A new local build can differ from the reviewed bytes. Use the retained approved pack or review a new dataset version if validation fails. The synthetic example cannot substitute for that pack.

For Guwahati and Chennai, place `optical.tif` and `a.osm` through `d.osm` in separate `cache/guwahati/` and `cache/chennai/` directories. The cache verifier checks existing files without network access in offline mode. Omitting `--offline` allows authorized downloads of missing inputs. Live OSM responses change over time. A checksum mismatch requires a retained snapshot or a new review.

```sh
root="$HOME/floodway-atlas"
.venv/bin/python -m packages.geo.india_sources "$root/cache" guwahati chennai --offline
.venv/bin/python -m packages.geo.india_atlas "$root/approved-kuttanad" "$root/cache" "$root/catalog"
unset FLOODWAY_ATLAS_DIR
FLOODWAY_ATLAS_CATALOG="$root/catalog" make demo
```

Each region gets a version derived from its manifest and asset hashes. The server validates and holds a complete regional snapshot in memory until restart. For the regional map, enable WebGL in the browser.

## Read the route comparison

The road layer uses a modern OpenStreetMap extract, © OpenStreetMap contributors, ODbL 1.0. It cannot establish road status in 2018, current passability, vehicle suitability or bridge integrity. The shortest route follows a directed graph between road nodes within 250 m of the selected endpoints. Snap offsets are reported separately. Distances exposed to candidate water, prior water and unknown coverage come from intersections with the original grid. Screening excludes edges with any of those exposures. Guwahati and Chennai have no paired radar observations, so every route metre remains unknown and screening is unavailable.

All routes remain unverified. Never use them for dispatch or navigation.

## Local API and checks

The demo binds to loopback. Catalogs and allowlisted public map layers require no bearer token. Keep credentials and private records out of those files. The server never publishes `network.json`.

| Read-only request | Behavior |
| --- | --- |
| `GET /atlas-data/{name}` | Single-area manifest and layers |
| `GET /atlas-catalog` | Installed regional entries |
| `GET /atlas-data/{region}/{name}?v={dataset_version}` | Versioned asset with ETag. A stale version returns 409. |
| `GET /atlas-route` | Requires a bearer token and `start_lon`, `start_lat`, `end_lon`, `end_lat` parameters. Include `region` for a catalog. |

Run the offline checks with the installed environment.

```sh
.venv/bin/python -m pytest -q tests/test_atlas*.py tests/test_india*.py tests/test_radar*.py
```
