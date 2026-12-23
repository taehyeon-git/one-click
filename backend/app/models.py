from sqlalchemy import CheckConstraint, ForeignKey, Integer, String, UniqueConstraint, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class VmSlot(Base):
    """The sole authoritative pointer to the currently allocated experience."""

    __tablename__ = "vm_slots"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_vm_slots_single_slot"),
        CheckConstraint(
            "state IN ('READY', 'PREPARING', 'ACTIVE', 'RESETTING', 'ERROR')",
            name="ck_vm_slots_state",
        ),
        UniqueConstraint("vm_id", name="uq_vm_slots_vm_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    vm_id: Mapped[str] = mapped_column(String(64), nullable=False)
    state: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default=text("'RESETTING'")
    )
    current_experience_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("experiences.id", name="fk_vm_slots_current_experience_id_experiences"),
        nullable=True,
    )


class BrowserSession(Base):
    __tablename__ = "browser_sessions"
    __table_args__ = (UniqueConstraint("token_hash", name="uq_browser_sessions_token_hash"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    csrf_token: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[int] = mapped_column(Integer, nullable=False)
    expires_at: Mapped[int] = mapped_column(Integer, nullable=False)


class Experience(Base):
    __tablename__ = "experiences"
    __table_args__ = (
        UniqueConstraint("lease_id", name="uq_experiences_lease_id"),
        CheckConstraint(
            "status IN ('PREPARING', 'ACTIVE', 'ENDED', 'EXPIRED')",
            name="ck_experiences_status",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    browser_session_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("browser_sessions.id", name="fk_experiences_browser_session_id"),
        nullable=False,
    )
    lease_id: Mapped[str] = mapped_column(String(36), nullable=False)
    scenario: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[int] = mapped_column(Integer, nullable=False)
    preparation_deadline: Mapped[int] = mapped_column(Integer, nullable=False)
    expires_at: Mapped[int | None] = mapped_column(Integer, nullable=True)


class StartKey(Base):
    __tablename__ = "start_keys"

    browser_session_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("browser_sessions.id", name="fk_start_keys_browser_session_id"),
        primary_key=True,
    )
    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    scenario: Mapped[str] = mapped_column(String(64), nullable=False)
    experience_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("experiences.id", name="fk_start_keys_experience_id"),
        nullable=False,
    )
