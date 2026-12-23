import multiprocessing
import sqlite3

import pytest
from alembic import command
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import Settings
from app.database import build_engine, migration_config
from app.errors import ApiError
from app.models import BrowserSession, Experience, StartKey, VmSlot
from app.session_service import start_experience, write_session

NOW = 1_700_000_000
BROWSER_IDS = ("browser-1", "browser-2")


@pytest.fixture
def resilience_engine(settings: Settings):
    command.upgrade(migration_config(settings), "head")
    engine = build_engine(settings)
    try:
        with Session(engine) as db, db.begin():
            db.get(VmSlot, 1).state = "READY"
            for index, browser_id in enumerate(BROWSER_IDS):
                db.add(
                    BrowserSession(
                        id=browser_id,
                        token_hash=f"{index:064x}",
                        csrf_token="c" * 64,
                        created_at=NOW,
                        expires_at=NOW + 3600,
                    )
                )
        yield engine
    finally:
        engine.dispose()


def _start_in_process(database_path, browser_id, barrier, results):
    """Spawn a fresh interpreter and engine, rather than sharing a thread lock."""
    settings = Settings(_env_file=None, app_env="test", database_path=database_path)
    engine = build_engine(settings)
    try:
        barrier.wait(timeout=15)
        try:
            with write_session(engine) as db:
                experience, created = start_experience(
                    db, db.get(BrowserSession, browser_id), "incident-response", "start", NOW, 60
                )
            results.put(("created" if created else "existing", experience.id))
        except ApiError as exc:
            results.put((exc.code, None))
    finally:
        engine.dispose()


def test_separate_processes_allocate_exactly_one_lease(settings, resilience_engine):
    context = multiprocessing.get_context("spawn")
    barrier = context.Barrier(len(BROWSER_IDS))
    results = context.Queue()
    workers = [
        context.Process(
            target=_start_in_process,
            args=(settings.database_path, browser_id, barrier, results),
        )
        for browser_id in BROWSER_IDS
    ]
    started = []
    try:
        for worker in workers:
            worker.start()
            started.append(worker)
        for worker in started:
            worker.join(timeout=20)
            assert worker.exitcode == 0, "allocation worker failed or exceeded its timeout"
        outcomes = [results.get(timeout=5) for _ in workers]
        assert sorted(status for status, _ in outcomes) == ["VM_BUSY", "created"]
        winner_id = next(experience_id for status, experience_id in outcomes if status == "created")
        with Session(resilience_engine) as db:
            assert db.scalar(select(func.count()).select_from(Experience)) == 1
            assert db.scalar(select(func.count()).select_from(StartKey)) == 1
            slot = db.get(VmSlot, 1)
            assert slot.state == "PREPARING"
            assert slot.current_experience_id == winner_id
    finally:
        for worker in started:
            if worker.is_alive():
                worker.terminate()
            worker.join(timeout=5)
            if worker.is_alive():
                worker.kill()
                worker.join(timeout=5)
            if not worker.is_alive():
                worker.close()
        results.close()
        results.join_thread()


def test_commit_failure_rolls_back_allocation_and_allows_same_key_retry(
    resilience_engine, monkeypatch
):
    attempted_commit = []

    def fail_commit(connection):
        # Fail at the DBAPI commit boundary, after every ORM write has been flushed.
        cursor = connection.cursor()
        try:
            cursor.execute(
                "SELECT state, current_experience_id, "
                "(SELECT count(*) FROM experiences), (SELECT count(*) FROM start_keys) "
                "FROM vm_slots WHERE id = 1"
            )
            attempted_commit.append(cursor.fetchone())
        finally:
            cursor.close()
        raise sqlite3.OperationalError("injected commit failure")

    with monkeypatch.context() as patch:
        patch.setattr(resilience_engine.dialect, "do_commit", fail_commit)
        with pytest.raises(ApiError) as error, write_session(resilience_engine) as db:
            start_experience(
                db, db.get(BrowserSession, BROWSER_IDS[0]), "incident-response", "retry", NOW, 60
            )
        assert error.value.status_code == 503
        assert error.value.code == "DATABASE_UNAVAILABLE"

    assert len(attempted_commit) == 1
    state, failed_id, experiences, keys = attempted_commit[0]
    assert state == "PREPARING" and failed_id is not None
    assert (experiences, keys) == (1, 1)
    with Session(resilience_engine) as db:
        slot = db.get(VmSlot, 1)
        assert slot.state == "READY"
        assert slot.current_experience_id is None
        assert db.scalar(select(func.count()).select_from(Experience)) == 0
        assert db.scalar(select(func.count()).select_from(StartKey)) == 0

    with write_session(resilience_engine) as db:
        experience, created = start_experience(
            db, db.get(BrowserSession, BROWSER_IDS[0]), "incident-response", "retry", NOW, 60
        )
        assert created
        assert experience.id != failed_id
    with Session(resilience_engine) as db:
        assert db.scalar(select(func.count()).select_from(Experience)) == 1
        assert db.scalar(select(func.count()).select_from(StartKey)) == 1
        assert db.get(VmSlot, 1).current_experience_id == experience.id
        assert db.get(StartKey, (BROWSER_IDS[0], "retry")).experience_id == experience.id


def test_sessions_migration_preserves_populated_baseline_and_enforces_foreign_key(settings):
    config = migration_config(settings)
    command.upgrade(config, "0001_vm_slot")
    engine = build_engine(settings)
    try:
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE vm_slots SET vm_id = 'existing-host', state = 'ERROR' WHERE id = 1")
            )
        command.upgrade(config, "head")
        with engine.connect() as connection:
            row = connection.execute(
                text("SELECT id, vm_id, state, current_experience_id FROM vm_slots")
            ).one()
            assert tuple(row) == (1, "existing-host", "ERROR", None)
            assert connection.scalar(text("PRAGMA foreign_keys")) == 1
            assert connection.execute(text("PRAGMA foreign_key_check")).all() == []
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text(
                    "UPDATE vm_slots SET current_experience_id = 'missing-experience' WHERE id = 1"
                )
            )
    finally:
        engine.dispose()
