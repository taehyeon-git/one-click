import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.config import Settings
from app.database import build_engine, migration_config


def test_upgrade_is_repeatable_and_does_not_reset_runtime_state(settings: Settings) -> None:
    config = migration_config(settings)
    command.upgrade(config, "head")
    engine = build_engine(settings)
    try:
        with engine.begin() as connection:
            connection.execute(text("UPDATE vm_slots SET state = 'ERROR' WHERE id = 1"))
        command.upgrade(config, "head")
        with engine.connect() as connection:
            assert connection.scalar(text("SELECT count(*) FROM vm_slots")) == 1
            assert connection.scalar(text("SELECT state FROM vm_slots")) == "ERROR"
            assert connection.scalar(text("PRAGMA foreign_keys")) == 1
        command.check(config)
    finally:
        engine.dispose()


def test_database_rejects_a_second_slot_and_invalid_state(settings: Settings) -> None:
    command.upgrade(migration_config(settings), "head")
    engine = build_engine(settings)
    try:
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text("INSERT INTO vm_slots (id, vm_id, state) VALUES (2, 'other', 'READY')")
            )
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(text("UPDATE vm_slots SET state = 'INVALID' WHERE id = 1"))
        with engine.connect() as connection:
            assert connection.scalar(text("SELECT state FROM vm_slots")) == "RESETTING"
    finally:
        engine.dispose()


def test_downgrade_and_reapply_on_disposable_database(settings: Settings) -> None:
    config = migration_config(settings)
    command.upgrade(config, "head")
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    engine = build_engine(settings)
    try:
        with engine.connect() as connection:
            row = connection.execute(text("SELECT id, vm_id, state FROM vm_slots")).one()
            assert tuple(row) == (1, "demo-01", "RESETTING")
    finally:
        engine.dispose()
