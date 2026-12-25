"""Store simulation snapshots, indexed district geometry and audit history."""

from alembic import op

revision = "0001"
down_revision = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS postgis")
    op.execute("""
        CREATE TABLE scenario (
            id text PRIMARY KEY,
            version bigint NOT NULL CHECK (version > 0),
            payload jsonb NOT NULL CHECK (payload @> '{"simulated": true}')
        )
    """)
    op.execute("""
        CREATE TABLE location (
            scenario_id text REFERENCES scenario(id) ON DELETE CASCADE,
            id text NOT NULL,
            point geometry(Point, 4326) NOT NULL,
            PRIMARY KEY (scenario_id, id)
        )
    """)
    op.execute("CREATE INDEX location_gist ON location USING gist (point)")
    op.execute("""
        CREATE TABLE road (
            scenario_id text NOT NULL,
            id text NOT NULL,
            source text NOT NULL,
            target text NOT NULL,
            path geometry(LineString, 4326) NOT NULL,
            PRIMARY KEY (scenario_id, id),
            FOREIGN KEY (scenario_id, source) REFERENCES location ON DELETE CASCADE,
            FOREIGN KEY (scenario_id, target) REFERENCES location ON DELETE CASCADE
        )
    """)
    op.execute("CREATE INDEX road_gist ON road USING gist (path)")
    op.execute("""
        CREATE TABLE audit (
            scenario_id text REFERENCES scenario(id),
            version bigint NOT NULL,
            actor text NOT NULL,
            occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            reason text NOT NULL,
            before_state jsonb NOT NULL,
            after_state jsonb NOT NULL,
            PRIMARY KEY (scenario_id, version)
        )
    """)


def downgrade() -> None:
    # PostGIS may already be shared by other applications.
    for table in ("audit", "road", "location", "scenario"):
        op.drop_table(table)
