from pydantic import SecretStr, field_validator, model_validator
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
    trusted_proxy_hops: int = 1  # proxies in front of the API (compose: web = 1; k8s: Traefik + web = 2). 0 ignores X-Forwarded-For
    login_rate_limit: int = 10
    login_rate_window_seconds: int = 900
    password_reset_minutes: int = 60  # lifetime of a "forgot password" link
    invite_minutes: int = 4320  # lifetime of the set-your-password link sent to new users (3 days)
    reset_rate_limit: int = 5  # forgot-password requests per IP + account per login_rate_window_seconds


    # ── Microsoft Entra ID sign-in (OIDC authorization code + PKCE, handled by the backend) ──
    environment: str = "development"  # "production" turns on Secure cookies and disables password login unless asked for
    ms_tenant_id: str = "ebd44379-62c4-41c8-8741-80fadcf2379e"  # Bilakhia Holdings Private Limited (single tenant)
    ms_client_id: str = "21c2f85f-955a-4fc8-a97e-b54f40e4d71d"  # Roomly app registration
    # Never has a default and is never logged. While empty, Microsoft sign-in is refused (fail closed).
    ms_client_secret: SecretStr = SecretStr("")
    ms_redirect_uri: str = ""  # defaults to {APP_URL}/api/auth/microsoft/callback
    # Local password login. Default: on in development, off in production. Set explicitly to override.
    password_login_enabled: bool | None = None
    login_transaction_seconds: int = 600  # a started Microsoft login must finish within this time
    session_idle_minutes: int = 120  # a session unused for this long expires
    session_max_hours: int = 12  # absolute session lifetime, whatever the activity
    session_cookie_secure: bool | None = None  # default: true in production or when APP_URL is https

    @field_validator("password_login_enabled", "session_cookie_secure", mode="before")
    @classmethod
    def _blank_is_unset(cls, v):
        return None if isinstance(v, str) and not v.strip() else v

    @model_validator(mode="after")
    def _derive(self) -> "Settings":
        prod = self.environment.lower() == "production"
        if self.password_login_enabled is None:
            self.password_login_enabled = not prod
        if self.session_cookie_secure is None:
            self.session_cookie_secure = prod or self.app_url.lower().startswith("https://")
        if not self.ms_redirect_uri:
            self.ms_redirect_uri = f"{self.app_url.rstrip('/')}/api/auth/microsoft/callback"
        return self

    @property
    def microsoft_configured(self) -> bool:
        return bool(self.ms_tenant_id and self.ms_client_id and self.ms_client_secret.get_secret_value())


settings = Settings()  # type: ignore[call-arg]
