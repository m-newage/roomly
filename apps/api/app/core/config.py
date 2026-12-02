from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://smartroom:smartroom@localhost:5432/smartroom"
    # Required: no default, so the API refuses to start without a real secret.
    jwt_secret: str
    jwt_expires_minutes: int = 480
    status_details: bool = False  # STATUS_DETAILS=true shows PID, Python version and the route list on the status page
    smtp_encryption_key: str = ""  # optional; defaults to a key derived from jwt_secret
    cors_origins: str = "http://localhost:3000"
    # IANA zone used for working-day rules. The office works Monday to Saturday, 09:00-19:00.
    default_timezone: str = "Asia/Kolkata"
    admin_domain_id: str = "admin"
    admin_password: str | None = None
    upload_dir: str = "uploads"
    max_upload_bytes: int = 20 * 1024 * 1024
    max_files_per_booking: int = 10
    app_url: str = "http://localhost:3000"
    login_rate_limit: int = 10
    login_rate_window_seconds: int = 900


settings = Settings()  # type: ignore[call-arg]
