import json
import os
from functools import lru_cache

from sqlalchemy import Connection, Engine, create_engine, text
from sqlalchemy.exc import ArgumentError


def database_url() -> str:
    url = os.getenv("DATABASE_URL")
    if not url:
        raise ArgumentError(
            "Set DATABASE_URL to a local PostgreSQL database with PostGIS"
        )
    return url.replace("postgresql://", "postgresql+psycopg://", 1)


@lru_cache
def engine() -> Engine:
    return create_engine(database_url(), pool_pre_ping=True, hide_parameters=True)


def audit(
    connection: Connection,
    scenario_id: str,
    version: int,
    actor: str,
    reason: str,
    before: dict,
    after: dict,
) -> None:
    connection.execute(
        text("""INSERT INTO audit
            (scenario_id, version, actor, reason, before_state, after_state)
            VALUES (:scenario, :version, :actor, :reason, CAST(:before AS jsonb), CAST(:after AS jsonb))
        """),
        {
            "scenario": scenario_id,
            "version": version,
            "actor": actor,
            "reason": reason,
            "before": json.dumps(before),
            "after": json.dumps(after),
        },
    )
