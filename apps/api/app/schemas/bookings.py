from datetime import datetime
from typing import Literal

from pydantic import EmailStr, Field, field_validator, model_validator

from app.models import MeetingMode, ServiceCategory
from app.schemas.common import CamelModel

# API labels <-> DB enum values. The frontend has always used these display names.
PLATFORM_LABELS = {
    "ZOOM": "Zoom",
    "GOOGLE_MEET": "Google Meet",
    "MS_TEAMS": "Teams",
    "WEBEX": "Webex",
    "OTHER": "Other",
}
PLATFORM_FROM_LABEL = {v: k for k, v in PLATFORM_LABELS.items()}
PLATFORM_FROM_LABEL.update({"Microsoft Teams": "MS_TEAMS", "MS Teams": "MS_TEAMS"})

Platform = Literal["Zoom", "Google Meet", "Teams", "Microsoft Teams", "MS Teams", "Webex", "Other"]


class ITRequirementsIn(CamelModel):
    vc_required: bool | None = None
    create_meeting_link: bool | None = None
    existing_link: str | None = Field(default=None, max_length=2000)
    generated_link: str | None = Field(default=None, max_length=2000)
    platform: Platform | None = None
    meeting_number: str | None = Field(default=None, max_length=100)
    meeting_password: str | None = Field(default=None, max_length=100)
    av_setup: bool | None = None
    support_standby: bool | None = None
    notes: str | None = None

    @field_validator("existing_link")
    @classmethod
    def _https_only(cls, v: str | None) -> str | None:
        if v and not v.lower().startswith(("https://", "http://")):
            raise ValueError("Meeting link must be an http(s) URL")
        return v or None


class ServiceRequestIn(CamelModel):
    category: ServiceCategory
    items: list[str] = []
    quantity: int = Field(default=1, ge=1)
    notes: str | None = None


class BookingCreate(CamelModel):
    room_id: str | None = None
    meeting_mode: MeetingMode | None = None  # derived from room/VC fields when omitted
    title: str = Field(min_length=1, max_length=200)
    start_time: datetime
    end_time: datetime
    participants: int = Field(ge=1, le=10000)
    company: str = Field(min_length=1, max_length=200)
    department: str = Field(min_length=1, max_length=200)
    chair_person: str = Field(min_length=1, max_length=200)
    book_for_user_id: str | None = None
    recurrence_id: str | None = None
    notify_emails: list[EmailStr] = Field(default_factory=list, max_length=20)
    attendee_ids: list[str] = Field(default=[], max_length=200)
    agenda: str | None = Field(default=None, max_length=5000)
    it_requirements: ITRequirementsIn | None = None
    service_requests: list[ServiceRequestIn] = []

    @model_validator(mode="after")
    def _times(self) -> "BookingCreate":
        if self.start_time.tzinfo is None or self.end_time.tzinfo is None:
            raise ValueError("startTime and endTime must include a UTC offset")
        if self.end_time <= self.start_time:
            raise ValueError("End time must be after start time")
        return self


class BookingUpdate(CamelModel):
    room_id: str | None = None
    meeting_mode: MeetingMode | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    start_time: datetime | None = None
    end_time: datetime | None = None
    participants: int | None = Field(default=None, ge=1, le=10000)
    company: str | None = Field(default=None, min_length=1, max_length=200)
    department: str | None = Field(default=None, min_length=1, max_length=200)
    chair_person: str | None = Field(default=None, min_length=1, max_length=200)
    notify_emails: list[EmailStr] | None = Field(default=None, max_length=20)
    attendee_ids: list[str] | None = Field(default=None, max_length=200)
    agenda: str | None = Field(default=None, max_length=5000)
    it_requirements: ITRequirementsIn | None = None


class StatusChange(CamelModel):
    status: Literal["CONFIRMED", "CANCELLED", "REJECTED"]
    cancellation_reason: str | None = Field(default=None, max_length=500)
