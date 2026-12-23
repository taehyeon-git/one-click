import logging
import traceback
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel
from starlette.responses import StreamingResponse

from app.application import create_app
from app.config import Settings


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

    with caplog.at_level(logging.ERROR), TestClient(app) as client:
        response = client.get("/test-failure")
        assert response.status_code == 500
        assert response.json()["error"]["code"] == "INTERNAL_ERROR"
        assert "private-error-sentinel" not in response.text
        assert "private-error-sentinel" not in caplog.text
        assert "Unhandled API error (RuntimeError)" in caplog.text


def test_stream_failure_aborts_without_leaking_original_exception(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    app = create_app(settings)

    def stream() -> Iterator[bytes]:
        yield b"started"
        raise RuntimeError("private-stream-sentinel")

    @app.get("/test-stream-failure")
    def fail_stream() -> StreamingResponse:
        return StreamingResponse(stream())

    with caplog.at_level(logging.ERROR), TestClient(app) as client:
        with pytest.raises(
            RuntimeError, match="API response failed after headers were sent"
        ) as err:
            client.get("/test-stream-failure")
    assert "private-stream-sentinel" not in "".join(traceback.format_exception(err.value))
    assert "private-stream-sentinel" not in caplog.text


def test_method_not_allowed_preserves_allow_header(settings: Settings) -> None:
    with TestClient(create_app(settings)) as client:
        response = client.post("/api/health")
        assert response.status_code == 405
        assert response.json()["error"]["code"] == "METHOD_NOT_ALLOWED"
        assert "GET" in response.headers["allow"]
