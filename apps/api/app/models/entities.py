from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, ExcludeConstraint, JSONB, TSTZRANGE
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, IdMixin, TimestampMixin, new_id
from app.models.enums import (
    BookingStatus,
    ITStatus,
    MeetingMode,
    RoomType,
    ServiceCategory,
    ServiceStatus,
    UserRole,
    VcPlatform,
)


def pg_enum(e: type, name: str) -> Enum:
    return Enum(e, name=name, native_enum=True, values_callable=lambda x: [m.value for m in x])


class Company(IdMixin, TimestampMixin, Base):
    __tablename__ = "companies"
    name: Mapped[str] = mapped_column(String(200))
    code: Mapped[str] = mapped_column(String(50), unique=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class Department(IdMixin, TimestampMixin, Base):
    __tablename__ = "departments"
    company_ids: Mapped[list[str]] = mapped_column(ARRAY(String), default=list)
    name: Mapped[str] = mapped_column(String(200))
    code: Mapped[str] = mapped_column(String(50), unique=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class Designation(IdMixin, TimestampMixin, Base):
    __tablename__ = "designations"
    company_ids: Mapped[list[str]] = mapped_column(ARRAY(String), default=list)
    name: Mapped[str] = mapped_column(String(200))
    code: Mapped[str] = mapped_column(String(50), unique=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class User(IdMixin, TimestampMixin, Base):
    __tablename__ = "users"
    name: Mapped[str] = mapped_column(String(200))
    domain_id: Mapped[str] = mapped_column(String(200), unique=True)
    email: Mapped[str] = mapped_column(String(320))
    password_hash: Mapped[str | None] = mapped_column(String(100))
    role: Mapped[UserRole] = mapped_column(pg_enum(UserRole, "user_role"), default=UserRole.EMPLOYEE)
    manual_role: Mapped[bool] = mapped_column(Boolean, default=False)
    company_id: Mapped[str | None] = mapped_column(ForeignKey("companies.id"))
    department_id: Mapped[str | None] = mapped_column(ForeignKey("departments.id"))
    designation_id: Mapped[str | None] = mapped_column(ForeignKey("designations.id"))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    last_login: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Microsoft Entra identity. Roomly access is granted by approving a (tenant, object id) pair, never by
    # e-mail address or by membership of the directory alone. Names and e-mails are profile data only.
    tenant_id: Mapped[str | None] = mapped_column(String(36))
    object_id: Mapped[str | None] = mapped_column(String(36))

    __table_args__ = (
        UniqueConstraint("tenant_id", "object_id", name="uq_users_tenant_object"),
        CheckConstraint("(tenant_id IS NULL) = (object_id IS NULL)", name="ck_users_entra_pair"),
    )


class LoginTransaction(IdMixin, Base):
    """A started Microsoft login. Server-side only: holds the nonce and PKCE verifier. One use, short life."""
    __tablename__ = "login_transactions"
    state_hash: Mapped[str] = mapped_column(String(64), unique=True)
    browser_hash: Mapped[str] = mapped_column(String(64))  # SHA-256 of the cookie that ties this to one browser
    nonce: Mapped[str] = mapped_column(String(100))
    code_verifier: Mapped[str] = mapped_column(String(128))
    next_path: Mapped[str] = mapped_column(String(200), default="/")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AuthSession(IdMixin, Base):
    """Opaque, revocable application session. Only the SHA-256 of the cookie value is stored."""
    __tablename__ = "auth_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    csrf_token: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))  # absolute lifetime
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ip_address: Mapped[str | None] = mapped_column(String(64))
    user_agent: Mapped[str | None] = mapped_column(String(300))


class PasswordResetToken(IdMixin, Base):
    """One-time password reset / invite link. Only the SHA-256 of the token is stored."""
    __tablename__ = "password_reset_tokens"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Room(IdMixin, TimestampMixin, Base):
    __tablename__ = "rooms"
    name: Mapped[str] = mapped_column(String(200))
    type: Mapped[RoomType] = mapped_column(pg_enum(RoomType, "room_type"))
    block: Mapped[str] = mapped_column(String(100))
    capacity: Mapped[int] = mapped_column(Integer)
    facilities: Mapped[list[str]] = mapped_column(ARRAY(String), default=list)
    image_url: Mapped[str | None] = mapped_column(Text)
    notify_email: Mapped[str] = mapped_column(String(500), default="")
    restricted: Mapped[bool] = mapped_column(Boolean, default=False)
    allowed_user_ids: Mapped[list[str]] = mapped_column(ARRAY(String), default=list)

    __table_args__ = (CheckConstraint("capacity > 0", name="ck_rooms_capacity_positive"),)


class Booking(IdMixin, TimestampMixin, Base):
    __tablename__ = "bookings"

    # NULL for VIRTUAL meetings (no physical room).
    room_id: Mapped[str | None] = mapped_column(ForeignKey("rooms.id"))
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    user_name: Mapped[str] = mapped_column(String(200))
    title: Mapped[str] = mapped_column(String(200))
    start_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[BookingStatus] = mapped_column(
        pg_enum(BookingStatus, "booking_status"), default=BookingStatus.CONFIRMED
    )
    participants: Mapped[int] = mapped_column(Integer)
    company: Mapped[str] = mapped_column(String(200))
    department: Mapped[str] = mapped_column(String(200))
    chair_person: Mapped[str] = mapped_column(String(200))
    agenda: Mapped[str | None] = mapped_column(Text)
    notify_emails: Mapped[list[str]] = mapped_column(ARRAY(String), default=list)
    # Users added to the meeting by the organiser (team lead). They are notified by e-mail.
    attendee_ids: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, server_default=text("'{}'"))
    recurrence_id: Mapped[str | None] = mapped_column(String(36))
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Why a request was rejected or a booking cancelled (shown to the requester).
    status_note: Mapped[str | None] = mapped_column(String(500))

    meeting_mode: Mapped[MeetingMode] = mapped_column(
        pg_enum(MeetingMode, "meeting_mode"), default=MeetingMode.IN_PERSON
    )
    platform: Mapped[VcPlatform | None] = mapped_column(pg_enum(VcPlatform, "vc_platform"))
    create_meeting_link: Mapped[bool] = mapped_column(Boolean, default=False)
    existing_link: Mapped[str | None] = mapped_column(Text)
    generated_link: Mapped[str | None] = mapped_column(Text)
    meeting_number: Mapped[str | None] = mapped_column(String(100))
    meeting_password: Mapped[str | None] = mapped_column(String(100))
    av_setup: Mapped[bool] = mapped_column(Boolean, default=False)
    support_standby: Mapped[bool] = mapped_column(Boolean, default=False)
    it_notes: Mapped[str | None] = mapped_column(Text)
    it_status: Mapped[ITStatus] = mapped_column(pg_enum(ITStatus, "it_status"), default=ITStatus.PENDING)
    it_archived: Mapped[bool] = mapped_column(Boolean, default=False)
    vc_account_ref: Mapped[str | None] = mapped_column(String(100))
    vc_external_event_id: Mapped[str | None] = mapped_column(String(200))

    service_requests: Mapped[list["ServiceRequest"]] = relationship(
        back_populates="booking", cascade="all, delete-orphan", lazy="selectin"
    )
    attachments: Mapped[list["BookingAttachment"]] = relationship(
        back_populates="booking", cascade="all, delete-orphan", lazy="selectin"
    )

    __table_args__ = (
        CheckConstraint("end_time > start_time", name="ck_bookings_time_order"),
        # Only a VIRTUAL meeting may be without a room.
        CheckConstraint("meeting_mode = 'VIRTUAL' OR room_id IS NOT NULL", name="ck_bookings_mode_room"),
        # Hard guarantee against double-booking, independent of application code.
        # Requires the btree_gist extension (created in the baseline migration).
        ExcludeConstraint(
            ("room_id", "="),
            (func.tstzrange(text("start_time"), text("end_time"), text("'[)'")), "&&"),
            where=text("status IN ('PENDING', 'CONFIRMED', 'COMPLETED') AND room_id IS NOT NULL"),
            using="gist",
            name="ex_bookings_no_overlap",
        ),
        Index("ix_bookings_room_time", "room_id", "start_time", "end_time"),
        Index("ix_bookings_user", "user_id"),
        Index("ix_bookings_status", "status"),
    )


class BlockedSlot(IdMixin, Base):
    __tablename__ = "blocked_slots"
    room_id: Mapped[str] = mapped_column(ForeignKey("rooms.id"))
    start_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    reason: Mapped[str] = mapped_column(Text)
    blocked_by: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        CheckConstraint("end_time > start_time", name="ck_blocked_slots_time_order"),
        Index("ix_blocked_room_time", "room_id", "start_time", "end_time"),
    )


class ServiceRequest(IdMixin, TimestampMixin, Base):
    __tablename__ = "service_requests"
    booking_id: Mapped[str] = mapped_column(ForeignKey("bookings.id", ondelete="CASCADE"))
    category: Mapped[ServiceCategory] = mapped_column(pg_enum(ServiceCategory, "service_category"))
    items: Mapped[list[str]] = mapped_column(ARRAY(String), default=list)
    quantity: Mapped[int] = mapped_column(Integer, default=1)
    notes: Mapped[str | None] = mapped_column(Text)
    status: Mapped[ServiceStatus] = mapped_column(
        pg_enum(ServiceStatus, "service_status"), default=ServiceStatus.PENDING
    )
    handled_by: Mapped[str | None] = mapped_column(String(36))
    handled_by_name: Mapped[str | None] = mapped_column(String(200))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    booking: Mapped[Booking] = relationship(back_populates="service_requests")


class BookingAttachment(IdMixin, Base):
    __tablename__ = "booking_attachments"
    booking_id: Mapped[str] = mapped_column(ForeignKey("bookings.id", ondelete="CASCADE"), index=True)
    filename: Mapped[str] = mapped_column(String(100))
    original_name: Mapped[str] = mapped_column(String(500))
    size: Mapped[int] = mapped_column(Integer)
    mime_type: Mapped[str] = mapped_column(String(200))
    uploaded_by: Mapped[str] = mapped_column(String(36))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    booking: Mapped[Booking] = relationship(back_populates="attachments")


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    user_name: Mapped[str] = mapped_column(String(200))
    action: Mapped[str] = mapped_column(String(50))
    details: Mapped[str] = mapped_column(Text)
    ip_address: Mapped[str | None] = mapped_column(String(64))
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)


class AppSetting(Base):
    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[dict] = mapped_column(JSONB)


class RoomBlockConfig(IdMixin, TimestampMixin, Base):
    __tablename__ = "room_block_configs"
    name: Mapped[str] = mapped_column(String(100))
    code: Mapped[str] = mapped_column(String(50), unique=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    it_email: Mapped[str] = mapped_column(String(500), default="")
    reception_email: Mapped[str] = mapped_column(String(500), default="")
    admin_email: Mapped[str] = mapped_column(String(500), default="")


class Facility(IdMixin, TimestampMixin, Base):
    __tablename__ = "facilities"
    name: Mapped[str] = mapped_column(String(100), unique=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
