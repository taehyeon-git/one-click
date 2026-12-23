import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.schemas import ErrorDetail, ErrorResponse

logger = logging.getLogger(__name__)


class ApiError(Exception):
    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


def error_response(status_code: int, code: str, message: str) -> JSONResponse:
    payload = ErrorResponse(error=ErrorDetail(code=code, message=message))
    return JSONResponse(
        status_code=status_code,
        content=payload.model_dump(),
        headers={"Cache-Control": "no-store"},
    )


class UnexpectedErrorBoundary:
    """Keep exception details out of both HTTP responses and ASGI server logs."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False

        async def track_response(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        try:
            await self.app(scope, receive, track_response)
        except Exception as exc:
            # Do not pass exc_info: it can expose SQL, paths, and submitted values.
            logger.error("Unhandled API error (%s)", type(exc).__name__)
            if response_started:
                # A second response would violate ASGI. Abort with sanitized context.
                raise RuntimeError("API response failed after headers were sent.") from None
            response = error_response(500, "INTERNAL_ERROR", "요청 처리 중 오류가 발생했습니다.")
            await response(scope, receive, send)


def register_error_handlers(app: FastAPI) -> None:
    # An Exception handler alone re-raises through Starlette to Uvicorn's logger.
    app.add_middleware(UnexpectedErrorBoundary)

    @app.exception_handler(SQLAlchemyError)
    async def handle_database_error(_request: Request, _exc: SQLAlchemyError) -> JSONResponse:
        return error_response(503, "DATABASE_UNAVAILABLE", "잠시 후 다시 시도해 주세요.")

    @app.exception_handler(ApiError)
    async def handle_api_error(_request: Request, exc: ApiError) -> JSONResponse:
        return error_response(exc.status_code, exc.code, exc.message)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        _request: Request, _exc: RequestValidationError
    ) -> JSONResponse:
        # Do not echo submitted values, cookies, tokens, or Pydantic's input field.
        return error_response(422, "VALIDATION_ERROR", "요청 형식을 확인해 주세요.")

    @app.exception_handler(HTTPException)
    async def handle_http_error(_request: Request, exc: HTTPException) -> JSONResponse:
        messages = {
            404: ("NOT_FOUND", "요청한 경로를 찾을 수 없습니다."),
            405: ("METHOD_NOT_ALLOWED", "허용되지 않은 요청 방식입니다."),
        }
        code, message = messages.get(exc.status_code, ("HTTP_ERROR", "요청을 처리할 수 없습니다."))
        response = error_response(exc.status_code, code, message)
        if exc.headers:
            response.headers.update(exc.headers)
        return response
