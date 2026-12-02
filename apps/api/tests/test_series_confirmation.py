from app.models import UserRole
from app.services import email as mail
from tests.conftest import booking_body, make_room, make_user, slot


async def test_series_confirmation_sends_one_mail_listing_the_occurrences(client, monkeypatch):
    sent = []

    async def fake_notify(_factory, kind, info):
        sent.append((kind, info))

    monkeypatch.setattr(mail, "notify", fake_notify)
    room = await make_room()
    _, lead = await make_user(UserRole.TEAM_LEAD)
    ids = []
    for i in range(3):
        r = await client.post("/api/bookings?deferEmail=1",
                              json=booking_body(room.id, *slot(48 + 24 * i), recurrenceId="series-1"), headers=lead)
        assert r.status_code == 201
        ids.append(r.json()["id"])
    assert sent == []
    r = await client.post(f"/api/bookings/{ids[0]}/send-confirmation?series=true", headers=lead)
    assert r.status_code == 200
    confirmations = [i for k, i in sent if k == "confirmation"]
    assert len(confirmations) == 1 and confirmations[0]["series_count"] == 3
    subject, _ = mail.render("confirmation", confirmations[0])
    assert "3 occurrences" in subject
