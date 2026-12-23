from collections.abc import Iterator
from contextlib import contextmanager
from uuid import uuid4

from sqlalchemy import Engine, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import BrowserSession, Experience, StartKey, VmSlot


@contextmanager
def write_session(engine: Engine) -> Iterator[Session]:
    """Serialize writers in SQLite before any reads or ownership decisions.

    The driver uses autocommit=False, so a transaction already exists. A first
    no-op write obtains its write reservation without a second BEGIN statement.
    Lock ownership is database-scoped and works across processes/API instances.
    """
    try:
        with Session(engine, expire_on_commit=False) as db, db.begin():
            result = db.execute(update(VmSlot).where(VmSlot.id == 1).values(id=1))
            if result.rowcount != 1:
                raise ApiError(503, "DATABASE_NOT_READY", "데이터베이스가 준비되지 않았습니다.")
            yield db
    except OperationalError:
        raise ApiError(503, "DATABASE_UNAVAILABLE", "잠시 후 다시 시도해 주세요.") from None


def get_current_experience(db: Session, browser_id: str) -> Experience | None:
    slot = db.get(VmSlot, 1)
    if slot is None:
        raise ApiError(503, "DATABASE_NOT_READY", "데이터베이스가 준비되지 않았습니다.")
    if slot.current_experience_id is None:
        return None
    experience = db.get(Experience, slot.current_experience_id)
    if experience is None or experience.browser_session_id != browser_id:
        return None
    return experience


def _lease_is_usable(slot: VmSlot, experience: Experience, now: int) -> bool:
    if slot.current_experience_id != experience.id or slot.state != experience.status:
        return False
    if experience.status == "PREPARING":
        return experience.preparation_deadline > now
    if experience.status == "ACTIVE":
        return experience.expires_at is not None and experience.expires_at > now
    return False


def start_experience(
    db: Session,
    browser: BrowserSession,
    scenario: str,
    key: str,
    now: int,
    preparation_timeout_seconds: int,
) -> tuple[Experience, bool]:
    """Allocate or recover a lease; caller must hold write_session's transaction.

    Expiry denies reuse but never releases the slot. Reset and activation belong
    to the lifecycle/host integration so an old desktop cannot reach a new owner.
    """
    slot = db.get(VmSlot, 1)
    if slot is None:
        raise ApiError(503, "DATABASE_NOT_READY", "데이터베이스가 준비되지 않았습니다.")

    previous = db.get(StartKey, (browser.id, key))
    if previous is not None:
        if previous.scenario != scenario:
            raise ApiError(
                409, "IDEMPOTENCY_CONFLICT", "같은 요청 키에 다른 내용을 사용할 수 없습니다."
            )
        experience = db.get(Experience, previous.experience_id)
        if (
            experience is None
            or experience.browser_session_id != browser.id
            or not _lease_is_usable(slot, experience, now)
        ):
            raise ApiError(409, "STALE_REQUEST", "이전 체험의 시작 요청을 재사용할 수 없습니다.")
        return experience, False

    if scenario != "incident-response":
        raise ApiError(422, "INVALID_SCENARIO", "지원하지 않는 시나리오입니다.")

    if slot.state not in {"READY", "PREPARING", "ACTIVE"}:
        raise ApiError(409, "VM_NOT_READY", "체험 환경이 아직 준비되지 않았습니다.")

    if slot.current_experience_id is not None:
        experience = db.get(Experience, slot.current_experience_id)
        if experience is None:
            raise ApiError(409, "VM_NOT_READY", "체험 환경이 아직 준비되지 않았습니다.")
        if experience.browser_session_id != browser.id:
            raise ApiError(409, "VM_BUSY", "다른 참가자가 체험 중입니다.")
        if not _lease_is_usable(slot, experience, now):
            raise ApiError(409, "SESSION_EXPIRED", "체험 사용권이 만료되었거나 사용할 수 없습니다.")
        db.add(
            StartKey(
                browser_session_id=browser.id,
                key=key,
                scenario=scenario,
                experience_id=experience.id,
            )
        )
        return experience, False

    if slot.state != "READY":
        raise ApiError(409, "VM_NOT_READY", "체험 환경이 아직 준비되지 않았습니다.")

    experience = Experience(
        id=str(uuid4()),
        browser_session_id=browser.id,
        lease_id=str(uuid4()),
        scenario=scenario,
        status="PREPARING",
        created_at=now,
        preparation_deadline=now + preparation_timeout_seconds,
        expires_at=None,
    )
    db.add(experience)
    # The slot FK must not point to an experience that has not been inserted yet.
    db.flush()
    slot.current_experience_id = experience.id
    slot.state = "PREPARING"
    db.add(
        StartKey(
            browser_session_id=browser.id,
            key=key,
            scenario=scenario,
            experience_id=experience.id,
        )
    )
    return experience, True
