"""Room requests: employees ask, team leads / administrators approve

Revision ID: 0004
Revises: 0003
"""
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

OVERLAP = "tstzrange(start_time, end_time, '[)')"


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE booking_status ADD VALUE IF NOT EXISTS 'REQUESTED'")
        op.execute("ALTER TYPE booking_status ADD VALUE IF NOT EXISTS 'REJECTED'")
    # Only approved/active bookings reserve the room. REQUESTED, REJECTED and CANCELLED do not.
    op.execute("ALTER TABLE bookings DROP CONSTRAINT ex_bookings_no_overlap")
    op.execute(f"""ALTER TABLE bookings ADD CONSTRAINT ex_bookings_no_overlap
        EXCLUDE USING gist (room_id WITH =, {OVERLAP} WITH &&)
        WHERE (status IN ('PENDING', 'CONFIRMED', 'COMPLETED') AND room_id IS NOT NULL)""")


def downgrade() -> None:
    op.execute("ALTER TABLE bookings DROP CONSTRAINT ex_bookings_no_overlap")
    op.execute(f"""ALTER TABLE bookings ADD CONSTRAINT ex_bookings_no_overlap
        EXCLUDE USING gist (room_id WITH =, {OVERLAP} WITH &&)
        WHERE (status <> 'CANCELLED' AND room_id IS NOT NULL)""")
