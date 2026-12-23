import hashlib
import re
import secrets
from datetime import UTC, datetime

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import BrowserSession, Experience, VmSlot

COOKIE_NAME = "oneclick_session"


def timestamp() -> int:
    return int(datetime.now(UTC).timestamp())


def utc_string(value: int) -> str:
    return datetime.fromtimestamp(value, UTC).isoformat().replace("+00:00", "Z")


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def require_origin(request: Request) -> None:
    if request.headers.getlist("origin") != [request.app.state.settings.public_origin]:
        raise ApiError(403, "ORIGIN_FORBIDDEN", "허용되지 않은 접속 출처입니다.")


def find_browser(db: Session, request: Request, now: int) -> BrowserSession | None:
    cookies = request.headers.getlist("cookie")
    if len(cookies) != 1:
        return None
    names = [part.split("=", 1)[0].strip() for part in cookies[0].split(";")]
    if names.count(COOKIE_NAME) != 1:
        return None
    token = request.cookies.get(COOKIE_NAME, "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return None
    browser = db.scalar(
        select(BrowserSession).where(
            BrowserSession.token_hash == token_digest(token), BrowserSession.expires_at > now
        )
    )
    # A read may wait behind a writer. Never authorize against the pre-wait clock.
    return browser if browser and browser.expires_at > max(now, timestamp()) else None


def require_browser(db: Session, request: Request, now: int) -> BrowserSession:
    browser = find_browser(db, request, now)
    if browser is None:
        raise ApiError(401, "AUTH_REQUIRED", "참가자 세션을 다시 생성해 주세요.")
    return browser


def require_csrf(request: Request, browser: BrowserSession) -> None:
    values = request.headers.getlist("x-csrf-token")
    if (
        len(values) != 1
        or not re.fullmatch(r"[a-f0-9]{64}", values[0])
        or not secrets.compare_digest(values[0], browser.csrf_token)
    ):
        raise ApiError(403, "CSRF_INVALID", "요청 검증에 실패했습니다.")


def require_desktop_lease(
    db: Session, browser: BrowserSession, lease_id: str, now: int, *, public_request: bool = False
) -> Experience:
    slot = db.get(VmSlot, 1)
    experience = (
        db.get(Experience, slot.current_experience_id)
        if slot and slot.current_experience_id
        else None
    )
    now = max(now, timestamp())
    if browser.expires_at <= now:
        raise ApiError(401, "AUTH_REQUIRED", "참가자 세션을 다시 생성해 주세요.")
    if (
        public_request
        and slot
        and experience
        and experience.browser_session_id == browser.id
        and experience.lease_id == lease_id
        and slot.state == experience.status == "PREPARING"
        and experience.preparation_deadline > now
    ):
        raise ApiError(409, "DESKTOP_NOT_READY", "체험 화면을 준비하고 있습니다.")
    if (
        not slot
        or slot.state != "ACTIVE"
        or not experience
        or experience.browser_session_id != browser.id
        or experience.lease_id != lease_id
        or experience.status != "ACTIVE"
        or experience.expires_at is None
        or experience.expires_at <= now
    ):
        raise ApiError(403, "DESKTOP_FORBIDDEN", "현재 체험의 화면에 접근할 수 없습니다.")
    return experience
