import secrets
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

from fastapi import APIRouter, Request, Response
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.security import require_browser, require_desktop_lease, require_origin, timestamp

router = APIRouter(prefix="/internal", include_in_schema=False)


@router.get("/desktop-auth")
def desktop_auth(request: Request) -> Response:
    expected = request.app.state.settings.internal_auth_token.get_secret_value()
    tokens = request.headers.getlist("x-internal-auth")
    if (
        not expected
        or len(tokens) != 1
        or not secrets.compare_digest(tokens[0].encode(), expected.encode())
    ):
        raise ApiError(403, "DESKTOP_FORBIDDEN", "화면 인증 요청이 허용되지 않습니다.")
    require_origin(request)
    uris = request.headers.getlist("x-original-uri")
    try:
        if len(uris) != 1 or len(uris[0]) > 256:
            raise ValueError
        uri = urlsplit(uris[0])
        query = parse_qs(uri.query, strict_parsing=True, keep_blank_values=True)
        if uri.scheme or uri.netloc or uri.fragment or uri.path != "/ws/desktop":
            raise ValueError
        if set(query) != {"lease_id"} or len(query["lease_id"]) != 1:
            raise ValueError
        lease_id = str(UUID(query["lease_id"][0]))
    except ValueError, KeyError:
        raise ApiError(403, "DESKTOP_FORBIDDEN", "화면 연결 정보가 올바르지 않습니다.") from None
    with Session(request.app.state.engine) as db:
        now = timestamp()
        browser = require_browser(db, request, now)
        require_desktop_lease(db, browser, lease_id, now)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
