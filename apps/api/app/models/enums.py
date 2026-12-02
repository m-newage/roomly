import enum


class UserRole(str, enum.Enum):
    EMPLOYEE = "EMPLOYEE"
    TEAM_LEAD = "TEAM_LEAD"
    RECEPTION = "RECEPTION"
    IT = "IT"
    ADMINISTRATION = "ADMINISTRATION"
    ADMIN = "ADMIN"


class RoomType(str, enum.Enum):
    CONFERENCE = "CONFERENCE"
    BOARD = "BOARD"


class BookingStatus(str, enum.Enum):
    CONFIRMED = "CONFIRMED"
    PENDING = "PENDING"
    CANCELLED = "CANCELLED"
    COMPLETED = "COMPLETED"
    # An employee asked for a room. Does NOT block the calendar until a team lead / administrator approves.
    REQUESTED = "REQUESTED"
    REJECTED = "REJECTED"


class MeetingMode(str, enum.Enum):
    """How the meeting is held.

    IN_PERSON: physical room only.
    VIRTUAL:   no room; online link only (Zoom / Google Meet / Teams / Webex).
    HYBRID:    physical room plus an online link.
    """

    IN_PERSON = "IN_PERSON"
    VIRTUAL = "VIRTUAL"
    HYBRID = "HYBRID"


class VcPlatform(str, enum.Enum):
    ZOOM = "ZOOM"
    GOOGLE_MEET = "GOOGLE_MEET"
    MS_TEAMS = "MS_TEAMS"
    WEBEX = "WEBEX"
    OTHER = "OTHER"


class ITStatus(str, enum.Enum):
    PENDING = "PENDING"
    IN_PROGRESS = "IN_PROGRESS"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"


class ServiceCategory(str, enum.Enum):
    FOOD_BEVERAGE = "FOOD_BEVERAGE"
    STATIONERY = "STATIONERY"
    EQUIPMENT = "EQUIPMENT"
    OTHER = "OTHER"


class ServiceStatus(str, enum.Enum):
    PENDING = "PENDING"
    IN_PROGRESS = "IN_PROGRESS"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"
