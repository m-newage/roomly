"""Virtual meetings may reserve a room

Revision ID: 0002
Revises: 0001
"""
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("ck_bookings_mode_room", "bookings", type_="check")
    op.create_check_constraint("ck_bookings_mode_room", "bookings", "meeting_mode = 'VIRTUAL' OR room_id IS NOT NULL")


def downgrade() -> None:
    op.drop_constraint("ck_bookings_mode_room", "bookings", type_="check")
    op.create_check_constraint("ck_bookings_mode_room", "bookings", "(meeting_mode = 'VIRTUAL') = (room_id IS NULL)")
