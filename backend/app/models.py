from sqlalchemy import CheckConstraint, Integer, String, UniqueConstraint, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class VmSlot(Base):
    """The single configured VM. Lease/session ownership is added in issue #5."""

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
