from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier
from time import time
from uuid import uuid4

import pytest
from alembic import command
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import event, func, select
from sqlalchemy.orm import Session

from app.application import create_app
from app.config import Settings
from app.database import build_engine, migration_config
from app.models import BrowserSession, Experience, VmSlot

ORIGIN = "https://testserver"
INTERNAL_TOKEN = "test-only-proxy-credential-with-sufficient-length"
COOKIE = "oneclick_session"


@pytest.fixture
def session_settings(settings: Settings) -> Settings:
    return Settings(
        _env_file=None,
        app_env="test",
        database_path=settings.database_path,
        public_origin=ORIGIN,
        internal_auth_token=SecretStr(INTERNAL_TOKEN),
    )


@pytest.fixture
def ready_engine(session_settings: Settings):
    command.upgrade(migration_config(session_settings), "head")
    engine = build_engine(session_settings)
    with Session(engine) as db, db.begin():
        db.get(VmSlot, 1).state = "READY"
    try:
        yield engine
    finally:
        engine.dispose()


@contextmanager
def browser(settings: Settings):
    with TestClient(create_app(settings), base_url=ORIGIN) as client:
        yield client


def bootstrap(client):
    response = client.post("/api/browser-session", headers={"Origin": ORIGIN})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response


def start(client, csrf, key="start-request-1", scenario="incident-response"):
    return client.post(
        "/api/session/start",
        headers={"Origin": ORIGIN, "X-CSRF-Token": csrf, "Idempotency-Key": key},
        json={"scenario": scenario},
    )


def activate(engine, session_id, expires_at=None):
    with Session(engine) as db, db.begin():
        db.get(VmSlot, 1).state = "ACTIVE"
        experience = db.get(Experience, session_id)
        experience.status = "ACTIVE"
        experience.expires_at = expires_at if expires_at is not None else int(time()) + 300


def auth_headers(lease_id):
    return {
        "Origin": ORIGIN,
        "X-Internal-Auth": INTERNAL_TOKEN,
        "X-Original-URI": f"/ws/desktop?lease_id={lease_id}",
    }


def test_bootstrap_cookie_restores_across_restart_and_is_not_stored_plaintext(
    session_settings, ready_engine
):
    with browser(session_settings) as client:
        first = bootstrap(client)
        cookie = client.cookies.get(COOKIE)
        assert cookie and len(cookie) >= 40
        attributes = first.headers["set-cookie"].lower()
        assert "httponly" in attributes
        assert "secure" in attributes
        assert "samesite=lax" in attributes
        assert "path=/" in attributes
        assert cookie not in first.text
        second = bootstrap(client)
        assert second.json() == first.json()
        assert client.cookies.get(COOKIE) == cookie
        cookies = dict(client.cookies)

    with browser(session_settings) as restarted:
        restarted.cookies.update(cookies)
        assert bootstrap(restarted).json() == first.json()
        assert restarted.cookies.get(COOKIE) == cookie

    with Session(ready_engine) as db:
        rows = db.scalars(select(BrowserSession)).all()
        assert len(rows) == 1
        assert rows[0].token_hash != cookie
        assert len(rows[0].token_hash) == 64
    assert cookie.encode() not in session_settings.database_path.read_bytes()


@pytest.mark.parametrize(
    "origin", [None, "null", "https://evil.example", ORIGIN + ".evil", ORIGIN + "/"]
)
def test_bootstrap_rejects_untrusted_origin_without_issuing_cookie(
    session_settings, ready_engine, origin
):
    with browser(session_settings) as client:
        headers = {} if origin is None else {"Origin": origin}
        response = client.post("/api/browser-session", headers=headers)
        assert response.status_code == 403
        assert response.headers["cache-control"] == "no-store"
        assert "set-cookie" not in response.headers
    with Session(ready_engine) as db:
        assert db.scalar(select(func.count()).select_from(BrowserSession)) == 0


def test_invalid_or_expired_cookie_gets_a_new_identity(session_settings, ready_engine):
    with browser(session_settings) as client:
        client.cookies.set(COOKIE, "invalid-session-token")
        bootstrap(client)
        first_cookie = client.cookies.get(COOKIE, domain="testserver.local", path="/")
        assert first_cookie and first_cookie != "invalid-session-token"
        client.cookies.clear()
        client.cookies.set(COOKIE, first_cookie)
        with Session(ready_engine) as db, db.begin():
            row = db.scalar(select(BrowserSession))
            row.expires_at = int(time()) - 1
        bootstrap(client)
        replacement = client.cookies.get(COOKIE, domain="testserver.local", path="/")
        assert replacement and replacement != first_cookie
    with Session(ready_engine) as db:
        assert db.scalar(select(func.count()).select_from(BrowserSession)) == 2


def test_start_requires_cookie_csrf_origin_and_idempotency_key(session_settings, ready_engine):
    with browser(session_settings) as client:
        assert client.get("/api/session/current").status_code == 401
        assert start(client, "not-a-csrf-token").status_code == 401
        csrf = bootstrap(client).json()["csrf_token"]
        cases = [
            ({"Origin": ORIGIN, "Idempotency-Key": "missing-csrf"}, 403),
            ({"Origin": ORIGIN, "X-CSRF-Token": "invalid", "Idempotency-Key": "bad-csrf"}, 403),
            (
                {
                    "Origin": "https://evil.example",
                    "X-CSRF-Token": csrf,
                    "Idempotency-Key": "bad-origin",
                },
                403,
            ),
            ({"Origin": ORIGIN, "X-CSRF-Token": csrf}, 422),
        ]
        for headers, expected in cases:
            response = client.post(
                "/api/session/start", headers=headers, json={"scenario": "incident-response"}
            )
            assert response.status_code == expected, response.text
            assert response.headers["cache-control"] == "no-store"
    with Session(ready_engine) as db:
        assert db.scalar(select(func.count()).select_from(Experience)) == 0
        assert db.get(VmSlot, 1).state == "READY"


def test_start_is_idempotent_and_persists_ownership_across_restart(session_settings, ready_engine):
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        assert client.get("/api/session/current").json()["session"] is None
        first = start(client, csrf)
        assert first.status_code == 202, first.text
        expected = first.json()["session"]
        assert expected["status"] == "PREPARING"
        assert expected["expires_at"] is None
        for key in ("start-request-1", "another-start-request"):
            repeated = start(client, csrf, key)
            assert repeated.status_code == 200, repeated.text
            assert repeated.json()["session"] == expected
            assert repeated.headers["cache-control"] == "no-store"
        conflict = start(client, csrf, "start-request-1", "different-scenario")
        assert conflict.status_code == 409
        assert conflict.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
        assert start(client, csrf, "unknown-scenario", "unknown").status_code == 422
        cookies = dict(client.cookies)
    with browser(session_settings) as restarted:
        restarted.cookies.update(cookies)
        response = restarted.get("/api/session/current")
        assert response.status_code == 200
        assert response.json()["session"] == expected
        assert response.headers["cache-control"] == "no-store"
    with Session(ready_engine) as db:
        assert db.scalar(select(func.count()).select_from(Experience)) == 1
        assert db.get(VmSlot, 1).current_experience_id == expected["session_id"]


def test_two_independent_apps_allocate_exactly_one_vm_on_simultaneous_start(
    session_settings, ready_engine
):
    with browser(session_settings) as first, browser(session_settings) as second:
        assert first.app.state.engine is not second.app.state.engine
        csrf_first = bootstrap(first).json()["csrf_token"]
        csrf_second = bootstrap(second).json()["csrf_token"]
        assert first.cookies.get(COOKIE) != second.cookies.get(COOKIE)
        barrier = Barrier(2)

        def compete(client, csrf):
            barrier.wait(timeout=10)
            return start(client, csrf)

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [
                executor.submit(compete, first, csrf_first),
                executor.submit(compete, second, csrf_second),
            ]
            responses = [future.result(timeout=15) for future in futures]
        assert sorted(response.status_code for response in responses) == [202, 409]
        winner = next(
            response.json()["session"] for response in responses if response.status_code == 202
        )
        loser_index = next(i for i, response in enumerate(responses) if response.status_code == 409)
        loser = (first, second)[loser_index]
        assert responses[loser_index].json()["error"]["code"] == "VM_BUSY"
        assert winner["lease_id"] not in responses[loser_index].text
        assert loser.get("/api/session/current").json()["session"] is None
        public = loser.get("/api/availability")
        assert public.status_code == 200
        assert public.json()["available"] is False
        assert winner["lease_id"] not in public.text
        assert winner["session_id"] not in public.text
    with Session(ready_engine) as db:
        assert db.scalar(select(func.count()).select_from(Experience)) == 1
        assert db.get(VmSlot, 1).state == "PREPARING"


def test_same_browser_simultaneous_starts_share_one_lease(session_settings, ready_engine):
    with browser(session_settings) as first, browser(session_settings) as second:
        csrf = bootstrap(first).json()["csrf_token"]
        second.cookies.update(dict(first.cookies))
        barrier = Barrier(2)

        def compete(client, key):
            barrier.wait(timeout=10)
            return start(client, csrf, key)

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [
                executor.submit(compete, first, "first-tab-start"),
                executor.submit(compete, second, "second-tab-start"),
            ]
            responses = [future.result(timeout=15) for future in futures]
        assert sorted(response.status_code for response in responses) == [200, 202]
        assert responses[0].json()["session"] == responses[1].json()["session"]
    with Session(ready_engine) as db:
        assert db.scalar(select(func.count()).select_from(Experience)) == 1


@pytest.mark.parametrize("state", ["RESETTING", "ERROR", "PREPARING", "ACTIVE"])
def test_unready_vm_never_allocates_a_lease(session_settings, ready_engine, state):
    with Session(ready_engine) as db, db.begin():
        db.get(VmSlot, 1).state = state
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        response = start(client, csrf)
        assert response.status_code == 409
        assert client.get("/api/availability").json()["available"] is False
    with Session(ready_engine) as db:
        assert db.scalar(select(func.count()).select_from(Experience)) == 0


def test_desktop_access_requires_active_owner_and_does_not_expose_unused_credentials(
    session_settings, ready_engine
):
    with browser(session_settings) as owner, browser(session_settings) as other:
        csrf = bootstrap(owner).json()["csrf_token"]
        other_csrf = bootstrap(other).json()["csrf_token"]
        experience = start(owner, csrf).json()["session"]
        request = {"lease_id": experience["lease_id"]}
        headers = {"Origin": ORIGIN, "X-CSRF-Token": csrf}
        response = owner.post("/api/session/desktop-access", headers=headers, json=request)
        assert response.status_code == 409
        activate(ready_engine, experience["session_id"])
        response = owner.post("/api/session/desktop-access", headers=headers, json=request)
        assert response.status_code == 200, response.text
        assert response.json() == {
            "websocket_url": f"wss://testserver/ws/desktop?lease_id={experience['lease_id']}"
        }
        assert response.headers["cache-control"] == "no-store"
        forbidden = other.post(
            "/api/session/desktop-access",
            headers={"Origin": ORIGIN, "X-CSRF-Token": other_csrf},
            json=request,
        )
        assert forbidden.status_code == 403


def test_internal_auth_accepts_only_current_active_owner(session_settings, ready_engine):
    with browser(session_settings) as owner, browser(session_settings) as other:
        csrf = bootstrap(owner).json()["csrf_token"]
        bootstrap(other)
        experience = start(owner, csrf).json()["session"]
        headers = auth_headers(experience["lease_id"])
        assert owner.get("/internal/desktop-auth", headers=headers).status_code == 403
        activate(ready_engine, experience["session_id"])
        response = owner.get("/internal/desktop-auth", headers=headers)
        assert response.status_code == 204
        assert response.content == b""
        assert response.headers["cache-control"] == "no-store"
        assert other.get("/internal/desktop-auth", headers=headers).status_code == 403
        other.cookies.clear()
        assert other.get("/internal/desktop-auth", headers=headers).status_code == 401


@pytest.mark.parametrize(
    "changed",
    [
        {"X-Internal-Auth": "wrong-proxy-token"},
        {"X-Internal-Auth": ""},
        {"Origin": "https://evil.example"},
        {"Origin": ""},
        {"X-Original-URI": "/ws/desktop"},
        {"X-Original-URI": "/other?lease_id=ignored"},
        {"X-Original-URI": "https://testserver/ws/desktop?lease_id=ignored"},
        {"X-Original-URI": f"/ws/desktop?lease_id={uuid4()}"},
    ],
)
def test_internal_auth_rejects_untrusted_proxy_origin_and_stale_lease(
    session_settings, ready_engine, changed
):
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        experience = start(client, csrf).json()["session"]
        activate(ready_engine, experience["session_id"])
        headers = auth_headers(experience["lease_id"])
        headers.update(changed)
        response = client.get("/internal/desktop-auth", headers=headers)
        assert response.status_code == 403
        assert response.headers["cache-control"] == "no-store"
        assert INTERNAL_TOKEN not in response.text
        assert client.cookies.get(COOKIE) not in response.text


def test_expired_lease_cannot_reconnect_or_be_reallocated_before_reset(
    session_settings, ready_engine
):
    with browser(session_settings) as owner, browser(session_settings) as other:
        csrf = bootstrap(owner).json()["csrf_token"]
        other_csrf = bootstrap(other).json()["csrf_token"]
        experience = start(owner, csrf).json()["session"]
        activate(ready_engine, experience["session_id"], expires_at=int(time()) - 1)
        response = owner.get("/internal/desktop-auth", headers=auth_headers(experience["lease_id"]))
        assert response.status_code == 403
        assert start(owner, csrf, "new-key").status_code == 409
        assert start(other, other_csrf).status_code == 409
        assert owner.get("/api/availability").json()["available"] is False
    with Session(ready_engine) as db:
        assert db.get(VmSlot, 1).current_experience_id == experience["session_id"]
        assert db.scalar(select(func.count()).select_from(Experience)) == 1


def test_expired_browser_cookie_cannot_access_owned_lease(session_settings, ready_engine):
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        experience = start(client, csrf).json()["session"]
        activate(ready_engine, experience["session_id"])
        with Session(ready_engine) as db, db.begin():
            db.scalar(select(BrowserSession)).expires_at = int(time()) - 1
        assert client.get("/api/session/current").status_code == 401
        response = client.get(
            "/internal/desktop-auth", headers=auth_headers(experience["lease_id"])
        )
        assert response.status_code == 401


def test_unconfigured_internal_proxy_credential_fails_closed(session_settings, ready_engine):
    session_settings.internal_auth_token = SecretStr("")
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        experience = start(client, csrf).json()["session"]
        activate(ready_engine, experience["session_id"])
        assert (
            client.get(
                "/internal/desktop-auth", headers=auth_headers(experience["lease_id"])
            ).status_code
            == 403
        )


def test_previous_key_and_lease_cannot_target_a_new_experience(session_settings, ready_engine):
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        old = start(client, csrf, "old-start").json()["session"]
        # Emulate the future lifecycle worker completing reset on this disposable DB.
        with Session(ready_engine) as db, db.begin():
            db.get(Experience, old["session_id"]).status = "ENDED"
            slot = db.get(VmSlot, 1)
            slot.state = "READY"
            slot.current_experience_id = None
        new = start(client, csrf, "new-start").json()["session"]
        assert new["lease_id"] != old["lease_id"]
        activate(ready_engine, new["session_id"])
        repeated_old = start(client, csrf, "old-start")
        assert repeated_old.status_code == 409
        assert repeated_old.json()["error"]["code"] == "STALE_REQUEST"
        assert (
            client.get("/internal/desktop-auth", headers=auth_headers(old["lease_id"])).status_code
            == 403
        )
        assert (
            client.get("/internal/desktop-auth", headers=auth_headers(new["lease_id"])).status_code
            == 204
        )


def test_preparation_timeout_does_not_allow_unsafe_reassignment(session_settings, ready_engine):
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        experience = start(client, csrf).json()["session"]
        with Session(ready_engine) as db, db.begin():
            db.get(Experience, experience["session_id"]).preparation_deadline = int(time()) - 1
        response = start(client, csrf, "new-start-key")
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "SESSION_EXPIRED"
        assert client.get("/api/availability").json()["available"] is False
    with Session(ready_engine) as db:
        assert db.get(VmSlot, 1).current_experience_id == experience["session_id"]
        assert db.scalar(select(func.count()).select_from(Experience)) == 1


def test_internal_auth_rejects_ambiguous_cookie_and_lease_queries(session_settings, ready_engine):
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        experience = start(client, csrf).json()["session"]
        activate(ready_engine, experience["session_id"])
        headers = auth_headers(experience["lease_id"])
        headers["X-Original-URI"] += "&lease_id=" + experience["lease_id"]
        assert client.get("/internal/desktop-auth", headers=headers).status_code == 403
        headers = auth_headers(experience["lease_id"])
        headers["X-Original-URI"] += "&unexpected=value"
        assert client.get("/internal/desktop-auth", headers=headers).status_code == 403
        headers = auth_headers(experience["lease_id"])
        cookie = client.cookies.get(COOKIE)
        headers["Cookie"] = f"{COOKIE}={cookie}; {COOKIE}={cookie}"
        assert client.get("/internal/desktop-auth", headers=headers).status_code == 401


def test_configured_vnc_password_is_only_returned_to_active_owner(
    session_settings, ready_engine, caplog
):
    session_settings.vnc_password = SecretStr("test-vnc-secret-sentinel")
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        experience = start(client, csrf).json()["session"]
        activate(ready_engine, experience["session_id"])
        response = client.post(
            "/api/session/desktop-access",
            headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
            json={"lease_id": experience["lease_id"]},
        )
        assert response.status_code == 200
        assert response.json()["vnc_credentials"] == {"password": "test-vnc-secret-sentinel"}
        assert response.headers["cache-control"] == "no-store"
        assert "test-vnc-secret-sentinel" not in caplog.text
        assert client.cookies.get(COOKIE) not in caplog.text
        assert csrf not in caplog.text


@pytest.mark.parametrize(
    "endpoint,expires,delayed_table",
    [
        ("internal", "browser", "browser_sessions"),
        ("desktop", "browser", "browser_sessions"),
        ("current", "browser", "browser_sessions"),
        ("internal", "lease", "experiences"),
        ("desktop", "lease", "experiences"),
        ("internal", "browser", "experiences"),
        ("desktop", "browser", "experiences"),
    ],
)
def test_read_wait_crossing_expiry_never_authorizes(
    session_settings, ready_engine, monkeypatch, endpoint, expires, delayed_table
):
    with browser(session_settings) as client:
        csrf = bootstrap(client).json()["csrf_token"]
        experience = start(client, csrf).json()["session"]
        now = int(time())
        activate(ready_engine, experience["session_id"], expires_at=now + 1)
        if expires == "browser":
            with Session(ready_engine) as db, db.begin():
                db.scalar(select(BrowserSession)).expires_at = now + 1
        clock = [now]
        for module in ("app.security", "app.api.sessions", "app.api.desktop"):
            monkeypatch.setattr(f"{module}.timestamp", lambda: clock[0])

        def advance_clock(_conn, _cursor, statement, _params, _context, _many):
            if f"FROM {delayed_table}" in statement:
                # Deterministic equivalent of a SELECT blocked past its request timestamp.
                clock[0] = now + 2

        engine = client.app.state.engine
        event.listen(engine, "after_cursor_execute", advance_clock)
        try:
            if endpoint == "internal":
                response = client.get(
                    "/internal/desktop-auth", headers=auth_headers(experience["lease_id"])
                )
            elif endpoint == "desktop":
                response = client.post(
                    "/api/session/desktop-access",
                    headers={"Origin": ORIGIN, "X-CSRF-Token": csrf},
                    json={"lease_id": experience["lease_id"]},
                )
            else:
                response = client.get("/api/session/current")
            assert response.status_code == (401 if expires == "browser" else 403)
            assert "vnc_credentials" not in response.json()
        finally:
            event.remove(engine, "after_cursor_execute", advance_clock)
