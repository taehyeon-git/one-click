from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.health import router as health_router
from app.config import Settings
from app.database import build_engine, migration_heads
from app.errors import register_error_handlers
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
            "Backend foundation. Participant sessions and VM control are not implemented yet."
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
    application.include_router(health_router)
    return application


app = create_app()
