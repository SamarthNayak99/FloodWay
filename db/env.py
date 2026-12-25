from alembic import context
from sqlalchemy import create_engine
from sqlalchemy.pool import NullPool

from apps.api.storage import database_url

with create_engine(database_url(), poolclass=NullPool).connect() as connection:
    context.configure(connection=connection, transactional_ddl=True)
    with context.begin_transaction():
        context.run_migrations()
