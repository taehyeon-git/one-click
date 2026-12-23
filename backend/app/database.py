import sqlite3

from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import URL, Engine, create_engine, event, select
from sqlalchemy.exc import SQLAlchemyError

from app.config import BACKEND_DIR, Settings
from app.models import VmSlot


def migration_config(settings: Settings) -> Config:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.attributes["settings"] = settings
    return config


def migration_heads(settings: Settings) -> set[str]:
    return set(ScriptDirectory.from_config(migration_config(settings)).get_heads())


def build_engine(settings: Settings) -> Engine:
    """Create a lazy engine; starting the API never creates/migrates the database."""
    engine = create_engine(
        URL.create("sqlite+pysqlite", database=str(settings.database_path)),
        connect_args={"check_same_thread": False, "autocommit": False, "timeout": 5},
        hide_parameters=True,
    )

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection: sqlite3.Connection, _record: object) -> None:
        previous_autocommit = connection.autocommit
        connection.autocommit = True
        cursor = connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
        finally:
            cursor.close()
            connection.autocommit = previous_autocommit

    return engine


def database_is_ready(engine: Engine, settings: Settings, expected_heads: set[str]) -> bool:
    if not settings.database_path.is_file():
        return False
    try:
        with engine.connect() as connection:
            current_heads = set(MigrationContext.configure(connection).get_current_heads())
            if current_heads != expected_heads:
                return False
            return connection.scalar(select(VmSlot.id).where(VmSlot.id == 1)) == 1
    except SQLAlchemyError, OSError:
        return False
