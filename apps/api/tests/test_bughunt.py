"""Bug-hunt probes. Tests marked xfail(strict=True) are confirmed defects (the reason says which);
unmarked tests pin behaviour that was probed and is correct."""
import re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import text

from app.db.session import SessionLocal
from app.main import app
from app.models import UserRole
from app.services.settings import set_setting
from tests.conftest import booking_body, make_room, make_user, slot

IST = ZoneInfo("Asia/Kolkata")


def bug(reason: str):
    """Marks a test that reproduced a real defect. The defect is fixed, so it now runs as a plain regression test."""
    return pytest.mark.regression_for_bug


def span(hours_from_now: int, minutes: int) -> tuple[str, str]:
    start, _ = slot(hours_from_now)
    return start, (datetime.fromisoformat(start) + timedelta(minutes=minutes)).isoformat()


def past_working_slot() -> tuple[str, str]:
    """A 1-hour slot three days ago at 10:00 IST on a day the office is open (Mon-Sat)."""
    d = (datetime.now(IST) - timedelta(days=3)).replace(hour=10, minute=0, second=0, microsecond=0)
    while d.isoweekday() == 7:
        d -= timedelta(days=1)
    return d.isoformat(), (d + timedelta(hours=1)).isoformat()


# ── Confirmed defects ─────────────────────────────────────────────────────────────────


@bug("PATCH /status returns the unredacted booking (meeting password, agenda) to any authenticated user "
     "when the requested status already matches; the early return runs before the authorisation check (bookings.py:374-375)")
async def test_idempotent_status_patch_leaks_meeting_secrets(client):
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, stranger = await make_user(UserRole.EMPLOYEE)
    b = (await client.post("/api/bookings", json=booking_body(
        None, *slot(48), agenda="Salary review",
        itRequirements={"existingLink": "https://zoom.us/j/1?pwd=x", "meetingPassword": "hunter2"},
    ), headers=lead)).json()
    assert b["status"] == "CONFIRMED"
    r = await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CONFIRMED"}, headers=stranger)
    assert r.status_code == 403 or (r.json()["itRequirements"]["meetingPassword"] is None and r.json()["agenda"] is None)


@bug("reschedule skips the past-start check (check_portal_rules(creating=False), bookings.py:272-273), "
     "so an approved booking can be moved into the past; creation and approval both reject this")
async def test_reschedule_into_the_past_is_rejected(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    b = (await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=lead)).json()
    start, end = past_working_slot()
    r = await client.put(f"/api/bookings/{b['id']}", json={"startTime": start, "endTime": end}, headers=lead)
    assert r.status_code == 400, r.text


@bug("approving a PENDING booking does not re-check its start time or portal rules (change_status, bookings.py:410-415), "
     "so a meeting that has already started can be approved and is then auto-completed")
async def test_pending_booking_cannot_be_approved_after_it_has_started(client):
    _, admin = await make_user(UserRole.ADMIN)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, reception = await make_user(UserRole.RECEPTION)
    assert (await client.put("/api/settings/portal", json={"autoApproveBookings": False}, headers=admin)).status_code == 200
    b = (await client.post("/api/bookings", json=booking_body(None, *slot(48)), headers=lead)).json()
    assert b["status"] == "PENDING"
    async with SessionLocal() as s:  # simulate the meeting time passing while it waited for approval
        await s.execute(text("UPDATE bookings SET start_time = now() - interval '2 hours', "
                             "end_time = now() - interval '1 hour' WHERE id = :id"), {"id": b["id"]})
        await s.commit()
    r = await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CONFIRMED"}, headers=reception)
    assert r.status_code == 400, r.text


@bug("PUT lowers participants below organiser plus members without re-checking; the count is only validated when "
     "attendeeIds is sent (update_booking, bookings.py:316-318). Breaks the 'members plus organiser cannot exceed participants' rule")
async def test_participants_cannot_drop_below_members_plus_organiser(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    m1, _ = await make_user(UserRole.EMPLOYEE)
    m2, _ = await make_user(UserRole.EMPLOYEE)
    b = await client.post("/api/bookings", json=booking_body(room.id, *slot(48), participants=3,
                                                             attendeeIds=[m1.id, m2.id]), headers=lead)
    assert b.status_code == 201, b.text
    r = await client.put(f"/api/bookings/{b.json()['id']}", json={"participants": 1}, headers=lead)
    assert r.status_code == 400, r.text


@bug("cancel_series lets any booker attach a booking to someone else's recurrenceId (client-supplied, unchecked), "
     "and then the series owner's cancel fails with 403 because the foreign item is in the set (bookings.py:515-525)")
async def test_foreign_booking_cannot_block_a_series_cancel(client):
    room = await make_room()
    _, lead_a = await make_user(UserRole.TEAM_LEAD)
    _, lead_b = await make_user(UserRole.TEAM_LEAD)
    series = "series-" + "a" * 8
    for h in (48, 72):
        assert (await client.post("/api/bookings", json=booking_body(room.id, *slot(h), recurrenceId=series),
                                  headers=lead_a)).status_code == 201
    # the second lead may not attach a booking to the first lead's series
    assert (await client.post("/api/bookings", json=booking_body(room.id, *slot(96), recurrenceId=series),
                              headers=lead_b)).status_code == 400
    r = await client.patch(f"/api/bookings/series/{series}/cancel", json={}, headers=lead_a)
    assert r.status_code == 200 and r.json()["cancelled"] == 2, r.text


@bug("participants is an INTEGER column with no upper bound, so 2**40 raises a DB out-of-range error and returns 500")
async def test_huge_participant_count_is_a_4xx_not_500(client):
    _, lead = await make_user(UserRole.TEAM_LEAD)
    r = await client.post("/api/bookings", json=booking_body(None, *slot(48), participants=2 ** 40), headers=lead)
    assert r.status_code in (400, 422), r.text


@bug("a NUL byte in a string field reaches psycopg, which raises ValueError, so the request returns 500 instead of 422")
async def test_nul_byte_in_title_is_a_4xx_not_500(client):
    _, lead = await make_user(UserRole.TEAM_LEAD)
    r = await client.post("/api/bookings", json=booking_body(None, *slot(48), title="Sync\x00now"), headers=lead)
    assert r.status_code in (400, 422), r.text


@bug("GET /conflicts/check accepts naive datetimes and the DB reads them in its session timezone (UTC here), "
     "so a real 10:00-11:00 IST clash is reported as free (bookings.py:94-110)")
async def test_conflicts_check_does_not_misread_naive_times(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    start, end = slot(48)  # 10:00 IST
    assert (await client.post("/api/bookings", json=booking_body(room.id, start, end), headers=lead)).status_code == 201
    r = await client.get("/api/bookings/conflicts/check", headers=lead,
                         params={"roomId": room.id, "startTime": start[:19], "endTime": end[:19]})
    assert r.status_code in (400, 422), r.text


@bug("update_profile commits an unknown companyId; the FK violation is not caught, so the response is 500 (routers/auth.py:111-118)")
async def test_profile_with_unknown_company_is_a_4xx(client):
    _, emp = await make_user(UserRole.EMPLOYEE)
    r = await client.put("/api/auth/profile", json={"companyId": "no-such-company"}, headers=emp)
    assert r.status_code in (400, 404, 422), r.text


@bug("PUT /users/{id} with domainId null calls .strip() on None -> AttributeError -> 500 (routers/users.py:215-216)")
async def test_user_patch_with_null_domain_id_is_a_4xx(client):
    target, _ = await make_user(UserRole.EMPLOYEE)
    _, admin = await make_user(UserRole.ADMIN)
    r = await client.put(f"/api/users/{target.id}", json={"domainId": None}, headers=admin)
    assert r.status_code == 200 and r.json()["domainId"] == target.domain_id, r.text  # null means "unchanged"


@pytest.mark.parametrize("patch", [{"maxBookingDuration": -1}, {"maxBookingDuration": 0}, {"timezone": "Mars/Olympus"}],
                         ids=["duration-negative", "duration-zero", "timezone-unknown"])
@bug("PUT /settings/portal stores any JSON value. Negative durations reject every booking, 0 silently becomes 2h, "
     "unknown zones are stored (write_portal, settings.py:20-28)")
async def test_portal_settings_are_validated(client, patch):
    _, admin = await make_user(UserRole.ADMIN)
    r = await client.put("/api/settings/portal", json=patch, headers=admin)
    assert r.status_code in (400, 422), r.text


@bug("an unknown stored timezone makes local_tz raise ZoneInfoNotFoundError, so every booking create returns 500 "
     "(services/booking_rules.py:108-109, 119)")
async def test_bad_stored_timezone_does_not_500_bookings(client):
    async with SessionLocal() as s:
        await set_setting(s, "portal", {"timezone": "Mars/Olympus"})
        await s.commit()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    r = await client.post("/api/bookings", json=booking_body(None, *slot(48)), headers=lead)
    assert r.status_code < 500, r.text


# ── Probed and correct (regression guards) ────────────────────────────────────────────


async def test_two_hours_exact_is_allowed_two_hours_plus_a_minute_is_not(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    s, e = span(48, 120)
    assert (await client.post("/api/bookings", json=booking_body(room.id, s, e), headers=lead)).status_code == 201
    s, e = span(96, 121)
    assert (await client.post("/api/bookings", json=booking_body(room.id, s, e), headers=lead)).status_code == 400


async def test_back_to_back_bookings_do_not_conflict(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    for h in (48, 49, 50):  # each one starts exactly when the previous one ends
        assert (await client.post("/api/bookings", json=booking_body(room.id, *slot(h)), headers=lead)).status_code == 201


async def test_role_change_applies_on_the_next_request(client):
    room = await make_room()
    emp, emp_h = await make_user(UserRole.EMPLOYEE)
    _, admin = await make_user(UserRole.ADMIN)
    assert (await client.put(f"/api/users/{emp.id}", json={"role": "TEAM_LEAD"}, headers=admin)).status_code == 200
    b = await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=emp_h)
    assert b.status_code == 201 and b.json()["status"] == "CONFIRMED"
    assert (await client.put(f"/api/users/{emp.id}", json={"role": "EMPLOYEE"}, headers=admin)).status_code == 200
    b2 = await client.post("/api/bookings", json=booking_body(room.id, *slot(72)), headers=emp_h)
    assert b2.status_code == 201 and b2.json()["status"] == "REQUESTED"


async def test_block_does_not_cover_a_pending_request_but_stops_its_approval(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, admin = await make_user(UserRole.ADMIN)
    req = (await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=emp)).json()
    assert req["status"] == "REQUESTED"
    s, e = slot(48)
    blk = await client.post("/api/blocked-slots", headers=admin,
                            json={"roomId": room.id, "startTime": s, "endTime": e, "reason": "Maintenance"})
    assert blk.status_code == 201, blk.text
    r = await client.patch(f"/api/bookings/{req['id']}/status", json={"status": "CONFIRMED"}, headers=lead)
    assert r.status_code == 409


async def test_final_states_cannot_be_approved_again(client):
    room = await make_room()
    _, emp = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    rejected = (await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=emp)).json()
    r = await client.patch(f"/api/bookings/{rejected['id']}/status", json={"status": "REJECTED", "cancellationReason": "No"}, headers=lead)
    assert r.status_code == 200
    assert (await client.patch(f"/api/bookings/{rejected['id']}/status", json={"status": "CONFIRMED"}, headers=lead)).status_code == 409
    cancelled = (await client.post("/api/bookings", json=booking_body(room.id, *slot(72)), headers=lead)).json()
    assert (await client.patch(f"/api/bookings/{cancelled['id']}/status", json={"status": "CANCELLED"}, headers=lead)).status_code == 200
    assert (await client.patch(f"/api/bookings/{cancelled['id']}/status", json={"status": "CONFIRMED"}, headers=lead)).status_code == 409


async def test_non_owner_cannot_cancel_a_booking(client):
    room = await make_room()
    _, owner = await make_user(UserRole.TEAM_LEAD)
    _, other_lead = await make_user(UserRole.TEAM_LEAD)
    _, emp = await make_user(UserRole.EMPLOYEE)
    b = (await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=owner)).json()
    assert (await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CANCELLED"}, headers=other_lead)).status_code == 403
    assert (await client.patch(f"/api/bookings/{b['id']}/status", json={"status": "CANCELLED"}, headers=emp)).status_code == 403


async def test_removing_a_member_hides_meeting_details_from_them(client):
    member, member_h = await make_user(UserRole.EMPLOYEE)
    _, lead = await make_user(UserRole.TEAM_LEAD)
    b = (await client.post("/api/bookings", json=booking_body(None, *slot(48), agenda="Review", participants=2,
                                                              attendeeIds=[member.id]), headers=lead)).json()
    assert (await client.get(f"/api/bookings/{b['id']}", headers=member_h)).json()["agenda"] == "Review"
    await client.put(f"/api/bookings/{b['id']}", json={"attendeeIds": []}, headers=lead)
    assert (await client.get(f"/api/bookings/{b['id']}", headers=member_h)).json()["agenda"] is None


async def test_deleting_rooms_or_users_with_bookings_is_409(client):
    room = await make_room()
    owner, owner_h = await make_user(UserRole.TEAM_LEAD)
    _, admin = await make_user(UserRole.ADMIN)
    assert (await client.post("/api/bookings", json=booking_body(room.id, *slot(48)), headers=owner_h)).status_code == 201
    assert (await client.delete(f"/api/rooms/{room.id}", headers=admin)).status_code == 409
    assert (await client.delete(f"/api/users/{owner.id}", headers=admin)).status_code == 409


async def test_booking_list_pagination_and_filters(client):
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    for h in (48, 49, 50):
        assert (await client.post("/api/bookings", json=booking_body(room.id, *slot(h)), headers=lead)).status_code == 201
    page = (await client.get("/api/bookings?page=2&limit=2", headers=lead)).json()
    assert page["total"] == 3 and len(page["data"]) == 1
    assert len((await client.get("/api/bookings?status=CONFIRMED", headers=lead)).json()) == 3
    assert len((await client.get(f"/api/bookings?date={slot(48)[0][:10]}", headers=lead)).json()) == 3
    assert (await client.get("/api/bookings?status=BOGUS", headers=lead)).status_code == 400
    assert (await client.get("/api/bookings?date=2026-02-30", headers=lead)).status_code == 400


async def test_attachments_are_limited_to_owner_and_staff(client):
    _, lead = await make_user(UserRole.TEAM_LEAD)
    _, stranger = await make_user(UserRole.EMPLOYEE)
    b = (await client.post("/api/bookings", json=booking_body(None, *slot(48)), headers=lead)).json()
    up = await client.post(f"/api/bookings/{b['id']}/attachments", headers=lead,
                           files={"files": ("notes.txt", b"hello world", "text/plain")})
    assert up.status_code == 201, up.text
    att = up.json()[0]["id"]
    again = await client.post(f"/api/bookings/{b['id']}/attachments", headers=stranger,
                              files={"files": ("x.txt", b"hi", "text/plain")})
    assert again.status_code == 403
    assert (await client.get(f"/api/attachments/{att}/download", headers=stranger)).status_code == 403
    assert (await client.get(f"/api/attachments/{att}/download", headers=lead)).status_code == 200


async def test_every_api_route_requires_a_token(client):
    public = {("/api/health", "GET"), ("/api/status", "GET"), ("/", "GET"), ("/api/auth/login", "POST"),
              ("/api/auth/forgot-password", "POST"), ("/api/auth/reset-password", "POST")}
    unguarded = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        path = re.sub(r"\{[^}]+\}", "00000000-0000-0000-0000-000000000000", route.path)
        for method in route.methods - {"HEAD", "OPTIONS"}:
            if (route.path, method) in public:
                continue
            kwargs = {} if method == "GET" else {"json": {}}
            r = await client.request(method, path, **kwargs)
            if r.status_code != 401:
                unguarded.append(f"{method} {route.path} -> {r.status_code}")
    assert not unguarded, unguarded
