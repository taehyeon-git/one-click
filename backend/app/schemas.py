from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    error: ErrorDetail


class HealthResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ok"] = "ok"


class ReadinessResponse(HealthResponse):
    database: Literal["ready"] = "ready"


class BrowserSessionResponse(BaseModel):
    csrf_token: str
    expires_at: datetime


class SessionDetail(BaseModel):
    session_id: UUID
    lease_id: UUID
    status: Literal["PREPARING", "ACTIVE", "ENDED", "EXPIRED"]
    scenario: str
    expires_at: datetime | None


class SessionResponse(BaseModel):
    session: SessionDetail | None
    server_time: datetime


class AvailabilityResponse(BaseModel):
    state: Literal["READY", "PREPARING", "ACTIVE", "RESETTING", "ERROR"]
    available: bool


class VncCredentials(BaseModel):
    password: str


class DesktopAccessResponse(BaseModel):
    websocket_url: str
    vnc_credentials: VncCredentials | None = None
