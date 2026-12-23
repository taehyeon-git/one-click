import logging

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.config import Settings
from app.main import create_app


class ExampleInput(BaseModel):
    count: int


def test_validation_does_not_echo_submitted_value(settings: Settings) -> None:
    app = create_app(settings)

    @app.post("/test-validation")
    def validate(payload: ExampleInput) -> ExampleInput:
        return payload

    with TestClient(app) as client:
        response = client.post("/test-validation", json={"count": "private-input-sentinel"})
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "VALIDATION_ERROR"
        assert "private-input-sentinel" not in response.text


def test_unexpected_error_does_not_expose_exception_details(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    app = create_app(settings)

    @app.get("/test-failure")
    def fail() -> None:
        raise RuntimeError("private-error-sentinel")

    with caplog.at_level(logging.ERROR), TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/test-failure")
        assert response.status_code == 500
        assert response.json()["error"]["code"] == "INTERNAL_ERROR"
        assert "private-error-sentinel" not in response.text
        assert "private-error-sentinel" not in caplog.text


def test_method_not_allowed_preserves_allow_header(settings: Settings) -> None:
    with TestClient(create_app(settings)) as client:
        response = client.post("/api/health")
        assert response.status_code == 405
        assert response.json()["error"]["code"] == "METHOD_NOT_ALLOWED"
        assert "GET" in response.headers["allow"]
