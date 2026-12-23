"""Initialize the single VM slot in a non-assignable state."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0001_vm_slot"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    table = op.create_table(
        "vm_slots",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("vm_id", sa.String(length=64), nullable=False),
        sa.Column("state", sa.String(length=16), server_default="RESETTING", nullable=False),
        sa.CheckConstraint("id = 1", name="ck_vm_slots_single_slot"),
        sa.CheckConstraint(
            "state IN ('READY', 'PREPARING', 'ACTIVE', 'RESETTING', 'ERROR')",
            name="ck_vm_slots_state",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("vm_id", name="uq_vm_slots_vm_id"),
    )
    op.bulk_insert(table, [{"id": 1, "vm_id": "demo-01", "state": "RESETTING"}])


def downgrade() -> None:
    op.drop_table("vm_slots")
