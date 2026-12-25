"""Short-lived simulation photos."""

from alembic import op

revision = "0003"
down_revision = "0002"


def upgrade():
    op.execute("""CREATE TABLE photo(
        request_id text NOT NULL, key text NOT NULL, image bytea NOT NULL,
        expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
        PRIMARY KEY(request_id,key))""")


def downgrade():
    op.drop_table("photo")
