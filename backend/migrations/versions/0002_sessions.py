"""Add anonymous browser sessions and a single current VM lease."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002_sessions"
down_revision: str | Sequence[str] | None = "0001_vm_slot"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "browser_sessions",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("csrf_token", sa.String(64), nullable=False),
        sa.Column("created_at", sa.Integer(), nullable=False),
        sa.Column("expires_at", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash", name="uq_browser_sessions_token_hash"),
    )
    op.create_table(
        "experiences",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("browser_session_id", sa.String(36), nullable=False),
        sa.Column("lease_id", sa.String(36), nullable=False),
        sa.Column("scenario", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("created_at", sa.Integer(), nullable=False),
        sa.Column("preparation_deadline", sa.Integer(), nullable=False),
        sa.Column("expires_at", sa.Integer(), nullable=True),
        sa.CheckConstraint(
            "status IN ('PREPARING', 'ACTIVE', 'ENDED', 'EXPIRED')",
            name="ck_experiences_status",
        ),
        sa.ForeignKeyConstraint(
            ["browser_session_id"],
            ["browser_sessions.id"],
            name="fk_experiences_browser_session_id",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("lease_id", name="uq_experiences_lease_id"),
    )
    op.create_table(
        "start_keys",
        sa.Column("browser_session_id", sa.String(36), nullable=False),
        sa.Column("key", sa.String(128), nullable=False),
        sa.Column("scenario", sa.String(64), nullable=False),
        sa.Column("experience_id", sa.String(36), nullable=False),
        sa.ForeignKeyConstraint(
            ["browser_session_id"], ["browser_sessions.id"], name="fk_start_keys_browser_session_id"
        ),
        sa.ForeignKeyConstraint(
            ["experience_id"], ["experiences.id"], name="fk_start_keys_experience_id"
        ),
        sa.PrimaryKeyConstraint("browser_session_id", "key"),
    )
    with op.batch_alter_table("vm_slots") as batch:
        batch.add_column(sa.Column("current_experience_id", sa.String(36), nullable=True))
        batch.create_foreign_key(
            "fk_vm_slots_current_experience_id_experiences",
            "experiences",
            ["current_experience_id"],
            ["id"],
        )


def downgrade() -> None:
    with op.batch_alter_table("vm_slots") as batch:
        batch.drop_constraint("fk_vm_slots_current_experience_id_experiences", type_="foreignkey")
        batch.drop_column("current_experience_id")
    op.drop_table("start_keys")
    op.drop_table("experiences")
    op.drop_table("browser_sessions")
