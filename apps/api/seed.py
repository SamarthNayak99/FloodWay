"""Import the fictional district atomically without resetting any running exercise."""

import json
import os

from sqlalchemy import Connection, text

from apps.api.domain import District
from apps.api.storage import audit, engine
from data.district import district
from packages.geo.overlay import paths


def seed(connection: Connection, scenario: str = "demo") -> bool:
    payload = district()
    origin = {"seed": payload["seed"]}
    if os.getenv("FLOODWAY_CUSTODY") == "1":
        payload["custody_policy"] = origin["custody_policy"] = "truck-v1"
    District.model_validate({**payload, "version": 1})
    created = connection.scalar(
        text("""INSERT INTO scenario(id, version, payload)
             VALUES (:id, 1, CAST(:payload AS jsonb))
             ON CONFLICT (id) DO NOTHING RETURNING id"""),
        {"id": scenario, "payload": json.dumps(payload)},
    )
    if not created:
        return False

    connection.execute(
        text("""INSERT INTO location (scenario_id, id, point)
             VALUES (:scenario, :id, ST_SetSRID(ST_MakePoint(:lon, :lat), 4326))"""),
        [{"scenario": scenario, **site} for site in payload["locations"]],
    )
    connection.execute(
        text("""INSERT INTO road (scenario_id, id, source, target, path)
            VALUES (:scenario, :id, :source, :target,
                ST_SetSRID(ST_GeomFromGeoJSON(:line),4326))"""),
        [
            {
                "scenario": scenario,
                **edge,
                "line": json.dumps(
                    {"type": "LineString", "coordinates": paths(payload)[edge["id"]]}
                ),
            }
            for edge in payload["edges"]
        ],
    )
    audit(connection, scenario, 1, "system", "seed", {}, origin)
    return True


if __name__ == "__main__":
    with engine().begin() as conn:
        print("Seeded" if seed(conn) else "Already seeded")
