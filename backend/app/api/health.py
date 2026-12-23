from fastapi import APIRouter, Request, Response

from app.database import database_is_ready
from app.errors import ApiError
from app.schemas import ErrorResponse, HealthResponse, ReadinessResponse

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health", response_model=HealthResponse, summary="API process liveness")
def health(response: Response) -> HealthResponse:
    response.headers["Cache-Control"] = "no-store"
    return HealthResponse()


@router.get(
    "/ready",
    response_model=ReadinessResponse,
    responses={
        503: {"model": ErrorResponse, "description": "Database is not initialized or ready"}
    },
    summary="API datastore readiness; does not report VM availability",
)
def ready(request: Request, response: Response) -> ReadinessResponse:
    state = request.app.state
    if not database_is_ready(state.engine, state.settings, state.expected_schema_heads):
        raise ApiError(503, "DATABASE_NOT_READY", "데이터베이스가 준비되지 않았습니다.")
    response.headers["Cache-Control"] = "no-store"
    return ReadinessResponse()
