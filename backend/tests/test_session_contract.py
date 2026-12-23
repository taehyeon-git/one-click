from fastapi.testclient import TestClient

from app.application import create_app


def test_openapi_describes_required_session_headers_and_errors(settings):
    with TestClient(create_app(settings)) as client:
        schema = client.get("/openapi.json").json()
        paths = schema["paths"]
    cookie = schema["components"]["securitySchemes"]["BrowserSession"]
    assert cookie["in"] == "cookie" and cookie["name"] == "oneclick_session"
    contracts = {
        "/api/browser-session": ("post", set(), {403, 503}),
        "/api/session/start": (
            "post",
            {"X-CSRF-Token", "Idempotency-Key"},
            {200, 202, 401, 403, 409, 422, 503},
        ),
        "/api/session/current": ("get", set(), {401, 503}),
        "/api/session/desktop-access": (
            "post",
            {"X-CSRF-Token"},
            {401, 403, 409, 503},
        ),
    }
    for path, (method, required, statuses) in contracts.items():
        operation = paths[path][method]
        assert {p["name"] for p in operation.get("parameters", []) if p["required"]} == required
        if path.startswith("/api/session/"):
            assert operation["security"] == [{"BrowserSession": []}]
        for status in statuses:
            assert str(status) in operation["responses"]
            if status >= 400:
                schema = operation["responses"][str(status)]["content"]["application/json"][
                    "schema"
                ]
                assert schema["$ref"].endswith("/ErrorResponse")
