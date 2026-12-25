"""Persist idempotency keys for committed operations."""

from alembic import op

revision = "0002"
down_revision = "0001"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE operation (
            scenario_id text NOT NULL,
            actor text NOT NULL,
            key text NOT NULL,
            version bigint NOT NULL,
            command jsonb NOT NULL,
            PRIMARY KEY (scenario_id, actor, key),
            FOREIGN KEY (scenario_id, version) REFERENCES audit
        )
    """)


def downgrade() -> None:
    op.drop_table("operation")
