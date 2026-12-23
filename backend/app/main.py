from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.desktop import router as desktop_router
from app.api.health import router as health_router
from app.api.sessions import router as sessions_router
from app.config import Settings
from app.database import build_engine, migration_heads
from app.errors import error_response, logger, register_error_handlers
from app.schemas import ErrorResponse


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings if settings is not None else Settings()
    engine = build_engine(settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        try:
            yield
        finally:
            engine.dispose()

    application = FastAPI(
        title="One Click API",
        version="0.1.0",
        description=(
            "Anonymous sessions and a single VM lease. VM lifecycle integration is pending."
        ),
        docs_url="/docs" if settings.api_docs_enabled else None,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.api_docs_enabled else None,
        lifespan=lifespan,
        responses={422: {"model": ErrorResponse}},
    )
    application.state.settings = settings
    application.state.engine = engine
    application.state.expected_schema_heads = migration_heads(settings)
    register_error_handlers(application)

    @application.middleware("http")
    async def disable_response_caching(request, call_next):
        try:
            response = await call_next(request)
        except Exception as exc:
            # Stop request exceptions before Uvicorn can log credential-bearing details.
            logger.error("Unhandled API error (%s)", type(exc).__name__)
            response = error_response(500, "INTERNAL_ERROR", "요청 처리 중 오류가 발생했습니다.")
        response.headers["Cache-Control"] = "no-store"
        return response

    application.include_router(health_router)
    application.include_router(sessions_router)
    application.include_router(desktop_router)
    return application


app = create_app()
