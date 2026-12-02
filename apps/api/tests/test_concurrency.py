import asyncio

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.db.session import SessionLocal
from tests.conftest import booking_body, make_room, make_user, slot


async def test_simultaneous_requests_cannot_reserve_the_same_room(client):
    """The acceptance test: N users race for one room/slot -> exactly one wins."""
    room = await make_room()
    users = [await make_user() for _ in range(20)]
    start, end = slot()

    responses = await asyncio.gather(*[
        client.post("/api/bookings", json=booking_body(room.id, start, end, title=f"Meeting {i}"), headers=h)
        for i, (_, h) in enumerate(users)
    ])

    codes = sorted(r.status_code for r in responses)
    assert codes.count(201) == 1, codes
    assert codes.count(409) == 19, codes
    async with SessionLocal() as s:
        n = (await s.execute(text("SELECT count(*) FROM bookings WHERE status <> 'CANCELLED'"))).scalar_one()
    assert n == 1


async def test_same_user_double_submit_creates_one_booking(client):
    room = await make_room()
    _, h = await make_user()
    start, end = slot()
    rs = await asyncio.gather(*[client.post("/api/bookings", json=booking_body(room.id, start, end), headers=h) for _ in range(5)])
    assert sorted(r.status_code for r in rs).count(201) == 1


async def test_different_rooms_do_not_block_each_other(client):
    rooms = [await make_room(f"R{i}") for i in range(5)]
    _, h = await make_user()
    start, end = slot()
    rs = await asyncio.gather(*[client.post("/api/bookings", json=booking_body(r.id, start, end), headers=h) for r in rooms])
    assert [r.status_code for r in rs] == [201] * 5


async def test_concurrent_reschedules_into_one_slot(client):
    """Two bookings are both moved into the same free slot at once: only one may succeed."""
    room = await make_room()
    _, h = await make_user()
    a = (await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=h)).json()
    b = (await client.post("/api/bookings", json=booking_body(room.id, *slot(50)), headers=h)).json()
    target_start, target_end = slot(60)
    rs = await asyncio.gather(*[
        client.put(f"/api/bookings/{x['id']}", json={"startTime": target_start, "endTime": target_end}, headers=h)
        for x in (a, b)
    ])
    assert sorted(r.status_code for r in rs) == [200, 409]


async def test_database_constraint_blocks_overlap_even_without_app_logic(client):
    """Defence in depth: raw SQL inserts cannot double-book either."""
    room = await make_room()
    user, _ = await make_user()
    sql = text("""INSERT INTO bookings (id, room_id, user_id, user_name, title, start_time, end_time, status,
        participants, company, department, chair_person, meeting_mode, create_meeting_link, av_setup,
        support_standby, it_status, it_archived, notify_emails)
        VALUES (:id, :room, :user, 'x', 't', now() + interval '1 day', now() + interval '1 day 1 hour', 'CONFIRMED',
        1, 'c', 'd', 'p', 'IN_PERSON', false, false, false, 'PENDING', false, '{}')""")
    async with SessionLocal() as s:
        await s.execute(sql, {"id": "b1", "room": room.id, "user": user.id})
        await s.commit()
    async with SessionLocal() as s:
        with pytest.raises(IntegrityError):
            await s.execute(sql, {"id": "b2", "room": room.id, "user": user.id})
            await s.commit()
