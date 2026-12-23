from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.application import create_app
from app.config import Settings
from app.database import build_engine, migration_config


def test_liveness_does_not_create_database_and_readiness_requires_migration(
    settings: Settings,
) -> None:
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/health").json() == {"status": "ok"}
        response = client.get("/api/ready")
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "DATABASE_NOT_READY"
        assert str(settings.database_path) not in response.text
        assert response.headers["cache-control"] == "no-store"
    assert not settings.database_path.parent.exists()


def test_migrated_database_is_ready_even_though_vm_is_not_assignable(settings: Settings) -> None:
    command.upgrade(migration_config(settings), "head")
    with TestClient(create_app(settings)) as client:
        response = client.get("/api/ready")
        assert response.status_code == 200
        assert response.json() == {"status": "ok", "database": "ready"}
        assert response.headers["cache-control"] == "no-store"
    engine = build_engine(settings)
    try:
        with engine.connect() as connection:
            assert connection.scalar(text("SELECT state FROM vm_slots WHERE id = 1")) == "RESETTING"
    finally:
        engine.dispose()


def test_stale_schema_and_missing_slot_fail_readiness(settings: Settings) -> None:
    command.upgrade(migration_config(settings), "head")
    app = create_app(settings)
    with TestClient(app) as client:
        with app.state.engine.begin() as connection:
            connection.execute(text("UPDATE alembic_version SET version_num = 'unknown'"))
        assert client.get("/api/ready").status_code == 503
        with app.state.engine.begin() as connection:
            connection.execute(
                text("UPDATE alembic_version SET version_num = :head"),
                {"head": next(iter(app.state.expected_schema_heads))},
            )
            connection.execute(text("DELETE FROM vm_slots"))
        assert client.get("/api/ready").status_code == 503


def test_corrupt_database_returns_generic_error(settings: Settings) -> None:
    settings.database_path.parent.mkdir(parents=True)
    settings.database_path.write_bytes(b"not a SQLite database")
    with TestClient(create_app(settings)) as client:
        response = client.get("/api/ready")
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "DATABASE_NOT_READY"
        assert str(settings.database_path) not in response.text


def test_openapi_only_exposes_implemented_routes_and_docs_can_be_disabled(
    settings: Settings,
) -> None:
    with TestClient(create_app(settings)) as client:
        schema = client.get("/openapi.json").json()
        assert set(schema["paths"]) == {
            "/api/health",
            "/api/ready",
            "/api/browser-session",
            "/api/availability",
            "/api/session/start",
            "/api/session/current",
            "/api/session/desktop-access",
        }
        assert client.get("/docs").status_code == 200
        response = client.post("/api/session/end", json={})
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "NOT_FOUND"
    with TestClient(create_app(settings.model_copy(update={"api_docs_enabled": False}))) as client:
        assert client.get("/docs").status_code == 404
        assert client.get("/openapi.json").status_code == 404
