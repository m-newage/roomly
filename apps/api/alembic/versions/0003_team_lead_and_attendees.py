"""Team lead role and meeting attendees

Revision ID: 0003
Revises: 0002
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'TEAM_LEAD' AFTER 'EMPLOYEE'")
    op.add_column("bookings", sa.Column("attendee_ids", postgresql.ARRAY(sa.String()), server_default=sa.text("'{}'"), nullable=False))


def downgrade() -> None:
    # Postgres cannot drop an enum value; TEAM_LEAD stays in the type.
    op.drop_column("bookings", "attendee_ids")
