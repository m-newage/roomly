"""Reason shown when a request is rejected or a booking cancelled

Revision ID: 0005
Revises: 0004
"""
import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("bookings", sa.Column("status_note", sa.String(500), nullable=True))


def downgrade() -> None:
    op.drop_column("bookings", "status_note")
