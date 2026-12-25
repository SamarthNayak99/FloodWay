import json
from copy import deepcopy
from hashlib import sha256

from data.district import district
from packages.geo.access import access, inspections
from packages.geo.roads import extract


def test_direction_and_counterfactual():
    data = district()
    data["statuses"] = {e["id"]: "verified" for e in data["edges"]}
    population = {"shelter-1": 100, "shelter-2": 30, "village-2": 25}
    result = access(data, population)
    assert result["from_depot"]["people"] == 100
    assert result["to_depot"]["people"] == 0
    data["statuses"].update(short="review", detour="closed")
    original = deepcopy(data)
    queue = inspections(data, population)
    assert [e["people"] for e in queue] == [100, 100, 0]
    assert data == original


def test_cache(tmp_path):
    path = tmp_path / "roads.json"
    path.write_text(
        json.dumps(
            {
                "elements": [
                    {"type": "node", "id": 1, "lon": 76.35, "lat": 9.4},
                    {"type": "node", "id": 2, "lon": 76.41, "lat": 9.4},
                    {
                        "type": "way",
                        "id": 5,
                        "nodes": [1, 2],
                        "tags": {"highway": "secondary", "oneway": "-1"},
                    },
                ]
            }
        )
    )
    digest = sha256(path.read_bytes()).hexdigest()
    segments = extract(path, digest)
    assert extract(path, digest) == segments
    assert (
        len(segments) == 1 and segments[0]["boundary"] and segments[0]["source"] == "2"
    )
    assert 6000 < segments[0]["length_m"] < 7000
