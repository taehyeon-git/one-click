import logging
from time import time

import pytest
from alembic import command
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError
from sqlalchemy.orm import Session

from app.application import create_app
from app.config import Settings
from app.database import migration_config
from app.models import Experience, VmSlot

ORIGIN = "https://testserver"
PROXY_TOKEN = "boundary-test-proxy-token-at-least-32-characters"


@pytest.fixture
def active_browser(settings):
    settings = Settings(
        _env_file=None,
        app_env="test",
        database_path=settings.database_path,
        public_origin=ORIGIN,
        internal_auth_token=SecretStr(PROXY_TOKEN),
        cookie_secure=True,
    )
    command.upgrade(migration_config(settings), "head")
    app = create_app(settings)
    with Session(app.state.engine) as db, db.begin():
        db.get(VmSlot, 1).state = "READY"
    with TestClient(app, base_url=ORIGIN) as client:
        bootstrap = client.post("/api/browser-session", headers={"Origin": ORIGIN})
        assert bootstrap.status_code == 200
        csrf = bootstrap.json()["csrf_token"]
        started = client.post(
            "/api/session/start",
            headers={"Origin": ORIGIN, "X-CSRF-Token": csrf, "Idempotency-Key": "boundary"},
            json={"scenario": "incident-response"},
        )
        assert started.status_code == 202
        experience = started.json()["session"]
        with Session(app.state.engine) as db, db.begin():
            db.get(VmSlot, 1).state = "ACTIVE"
            row = db.get(Experience, experience["session_id"])
            row.status = "ACTIVE"
            row.expires_at = int(time()) + 300
        yield client, csrf, experience["lease_id"]


def test_duplicate_origin_cannot_bootstrap(active_browser):
    client, _, _ = active_browser
    response = client.post("/api/browser-session", headers=[("Origin", ORIGIN), ("Origin", ORIGIN)])
    assert response.status_code == 403
    assert "set-cookie" not in response.headers
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("duplicate_name", ["X-CSRF-Token", "Idempotency-Key"])
def test_duplicate_mutation_headers_fail_closed(active_browser, duplicate_name):
    client, csrf, _ = active_browser
    headers = [("Origin", ORIGIN), ("X-CSRF-Token", csrf), ("Idempotency-Key", "boundary")]
    headers.append((duplicate_name, csrf if duplicate_name == "X-CSRF-Token" else "boundary"))
    response = client.post(
        "/api/session/start", headers=headers, json={"scenario": "incident-response"}
    )
    assert response.status_code in {403, 422}
    assert response.headers["cache-control"] == "no-store"


def test_non_ascii_csrf_fails_without_server_error(active_browser):
    client, _, _ = active_browser
    response = client.post(
        "/api/session/start",
        headers=[
            (b"Origin", ORIGIN.encode()),
            (b"X-CSRF-Token", b"\xff" * 64),
            (b"Idempotency-Key", b"boundary"),
        ],
        json={"scenario": "incident-response"},
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "CSRF_INVALID"


@pytest.mark.parametrize("separate_headers", [False, True])
def test_ambiguous_authentication_cookies_are_rejected(active_browser, separate_headers):
    client, _, _ = active_browser
    cookie = client.cookies.get("oneclick_session")
    value = f"oneclick_session={cookie}"
    headers = (
        [("Cookie", value), ("Cookie", value)]
        if separate_headers
        else {"Cookie": f"{value}; {value}"}
    )
    response = client.get("/api/session/current", headers=headers)
    assert response.status_code in {401, 403}
    assert response.headers["cache-control"] == "no-store"
    assert cookie not in response.text


def test_cookie_parser_whitespace_cannot_hide_duplicate_name(active_browser):
    client, _, _ = active_browser
    cookie = client.cookies.get("oneclick_session")
    response = client.get(
        "/api/session/current",
        headers={"Cookie": f"oneclick_session={cookie}; oneclick_session ={cookie}"},
    )
    assert response.status_code in {401, 403}


@pytest.mark.parametrize("duplicate_name", ["X-Internal-Auth", "X-Original-URI", "Origin"])
def test_ambiguous_proxy_headers_are_rejected(active_browser, duplicate_name):
    client, _, lease = active_browser
    values = {
        "Origin": ORIGIN,
        "X-Internal-Auth": PROXY_TOKEN,
        "X-Original-URI": f"/ws/desktop?lease_id={lease}",
    }
    headers = [*values.items(), (duplicate_name, values[duplicate_name])]
    response = client.get("/internal/desktop-auth", headers=headers)
    assert response.status_code == 403
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("suffix", ["&lease_id=", "&unexpected=", "&lease_id={lease}"])
def test_proxy_uri_rejects_empty_and_duplicate_parameters(active_browser, suffix):
    client, _, lease = active_browser
    response = client.get(
        "/internal/desktop-auth",
        headers={
            "Origin": ORIGIN,
            "X-Internal-Auth": PROXY_TOKEN,
            "X-Original-URI": f"/ws/desktop?lease_id={lease}" + suffix.format(lease=lease),
        },
    )
    assert response.status_code == 403


def test_unexpected_exception_is_contained_before_asgi_server_logging(settings, caplog):
    app = create_app(settings)

    @app.get("/test-unexpected")
    def fail():
        raise RuntimeError("credential-must-not-log")

    # Default raise_server_exceptions=True proves the exception does not escape ASGI.
    with caplog.at_level(logging.ERROR), TestClient(app) as client:
        response = client.get("/test-unexpected")
        assert response.status_code == 500
        assert response.headers["cache-control"] == "no-store"
        assert "credential-must-not-log" not in response.text
        assert "credential-must-not-log" not in caplog.text


@pytest.mark.parametrize(
    "overrides",
    [
        {"public_origin": "http://play.example.com"},
        {"cookie_secure": False},
        {"public_origin": "https://play.example.com/path"},
        {"public_origin": "https://user:password@play.example.com"},
        {"internal_auth_token": "short"},
    ],
)
def test_production_rejects_unsafe_configuration(overrides):
    values = {
        "app_env": "production",
        "public_origin": "https://play.example.com",
        "cookie_secure": True,
        "internal_auth_token": SecretStr(""),
        **overrides,
    }
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **values)


def test_http_cookie_override_is_limited_to_local_development():
    local = Settings(
        _env_file=None,
        app_env="development",
        public_origin="http://127.0.0.1:8000",
        cookie_secure=False,
    )
    assert local.cookie_secure is False
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            app_env="development",
            public_origin="http://192.168.1.2:8000",
            cookie_secure=False,
        )
