import logging
import re
import time
from pathlib import Path
from typing import Generator, Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from fastapi import Request
from sqlalchemy import create_engine, event
from sqlalchemy.exc import DisconnectionError, OperationalError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=Path(__file__).parent / ".env",
        extra="ignore"
    )

    database_url: str = Field(alias="DATABASE_URL")
    secret_key: str = Field(alias="SECRET_KEY")
    is_dev: bool = Field(default=False, alias="IS_DEV")
    cookie_domain: str | None = Field(
        default=None,
        alias="COOKIE_DOMAIN"
    )
    cookie_samesite: Literal["lax", "strict", "none"] | None = Field(
        default=None, alias="COOKIE_SAMESITE"
    )
    resend_api_key: str | None = Field(default=None, alias="RESEND_API_KEY")
    password_reset_from: str | None = Field(default=None, alias="PASSWORD_RESET_FROM")
    frontend_base_url: str | None = Field(default=None, alias="FRONTEND_BASE_URL")
    public_api_base_url: str = Field(default="https://api.bookvane.me", alias="PUBLIC_API_BASE_URL")
    reading_v3_enabled: bool = Field(default=False, alias="READING_V3_ENABLED")
    reading_v3_user_ids: str = Field(default="", alias="READING_V3_USER_IDS")
    admin_emails: str = Field(default="", alias="ADMIN_EMAILS")
    catalogue_user_agent: str = Field(default="Bookvane (https://bookvane.me)", alias="CATALOGUE_USER_AGENT")
    catalogue_promote_daily_cap: int = Field(default=2000, ge=0, alias="CATALOGUE_PROMOTE_DAILY_CAP")
    catalogue_worker_enabled: bool = Field(default=True, alias="CATALOGUE_WORKER_ENABLED")
    google_books_api_key: SecretStr | None = Field(default=None, alias="GOOGLE_BOOKS_API_KEY")
    google_books_enabled: bool = Field(default=False, alias="GOOGLE_BOOKS_ENABLED")
    external_catalogue_enabled: bool = Field(default=False, alias="EXTERNAL_CATALOGUE_ENABLED")
    external_catalogue_token: SecretStr | None = Field(default=None, alias="EXTERNAL_CATALOGUE_TOKEN")
    # A service key for the weekly catalogue-health job (admin endpoints only). Unset means that route of access is closed.
    admin_api_key: SecretStr | None = Field(default=None, alias="ADMIN_API_KEY")
    library_import_max_database_mb: int = Field(default=800, ge=100, le=800, alias="LIBRARY_IMPORT_MAX_DATABASE_MB")
    # Billing (T77A). Stripe test mode only until STRIPE_ALLOW_LIVE=yes; every value is unset by default, which turns billing off.
    stripe_secret_key: SecretStr | None = Field(default=None, alias="STRIPE_SECRET_KEY")
    stripe_webhook_secret: SecretStr | None = Field(default=None, alias="STRIPE_WEBHOOK_SECRET")
    stripe_price_patron_month: str | None = Field(default=None, alias="STRIPE_PRICE_PATRON_MONTH")
    stripe_price_patron_year: str | None = Field(default=None, alias="STRIPE_PRICE_PATRON_YEAR")
    stripe_price_clubplus_month: str | None = Field(default=None, alias="STRIPE_PRICE_CLUBPLUS_MONTH")
    stripe_price_clubplus_year: str | None = Field(default=None, alias="STRIPE_PRICE_CLUBPLUS_YEAR")
    stripe_price_clublarge_month: str | None = Field(default=None, alias="STRIPE_PRICE_CLUBLARGE_MONTH")
    stripe_price_clublarge_year: str | None = Field(default=None, alias="STRIPE_PRICE_CLUBLARGE_YEAR")
    stripe_allow_live: bool = Field(default=False, alias="STRIPE_ALLOW_LIVE")
    # Pricing build (15 Dec). Until BILLING_PUBLIC=yes only admins (ADMIN_EMAILS) can buy or see the billing screens.
    billing_public: bool = Field(default=False, alias="BILLING_PUBLIC")
    stripe_tax_enabled: bool = Field(default=False, alias="STRIPE_TAX_ENABLED")            # on once Michael's WA registration is in Stripe Tax
    stripe_terms_consent: bool = Field(default=False, alias="STRIPE_TERMS_CONSENT")         # on once the Terms URL is set in Stripe
    terms_version: str = Field(default="draft", alias="TERMS_VERSION")                      # stored with every consent (D9)
    stripe_coupon_founding_club: str | None = Field(default=None, alias="STRIPE_COUPON_FOUNDING_CLUB")
    stripe_coupon_founding_patron: str | None = Field(default=None, alias="STRIPE_COUPON_FOUNDING_PATRON")
    sentry_dsn: str | None = Field(default=None, alias="SENTRY_DSN")
    sentry_environment: str | None = Field(default=None, alias="SENTRY_ENVIRONMENT")

    @field_validator("reading_v3_user_ids")
    @classmethod
    def check_reading_allowlist(cls, value: str) -> str:
        from uuid import UUID
        return ",".join(str(UUID(item.strip())) for item in value.split(",") if item.strip())

    @field_validator("database_url")
    @classmethod
    def check_postgres(cls, v: str) -> str:
        if not v.startswith(
            ("postgresql://", "postgresql+psycopg2://")
        ):
            raise ValueError(
                "DATABASE_URL must be a valid PostgreSQL connection string"
            )
        return v

    @model_validator(mode="after")
    def check_stripe_test_mode(self):
        key = self.stripe_secret_key.get_secret_value() if self.stripe_secret_key else ""
        if key and not self.stripe_allow_live and not key.startswith(("sk_test_", "rk_test_")):
            raise ValueError("STRIPE_SECRET_KEY must be a test-mode key (sk_test_ or rk_test_) unless STRIPE_ALLOW_LIVE=yes")
        return self

    @model_validator(mode="after")
    def check_production_security(self):
        if not self.is_dev:
            if len(self.secret_key.encode("utf-8")) < 32:
                raise ValueError("Production SECRET_KEY must be at least 32 bytes")
            if self.frontend_base_url and not self.frontend_base_url.startswith("https://"):
                raise ValueError("Production FRONTEND_BASE_URL must use HTTPS")
        return self


settings = Settings()

# A new connection must never hang: Neon's host resolves to several addresses, and with no limit one unanswered attempt
# held requests for about 20 s (2 Dec). connect_timeout makes libpq give up on an address after 5 s and try the next;
# keepalives let a silently dropped connection be noticed instead of waited on.
_CONNECT_ARGS = ({"connect_timeout": 5, "keepalives": 1, "keepalives_idle": 30, "keepalives_interval": 10,
                  "keepalives_count": 3} if settings.database_url.startswith("postgresql") else {})
# JIT off for the app's connections. PostgreSQL's JIT compiles a query once its estimated cost passes 100,000; on the big catalogue
# statements (next-read, the mix count) that compile took seconds on a slow CPU, longer than running the query (3 Dec CI evidence).
# A pooled Neon host ("-pooler", PgBouncer) refuses startup options, so there the setting is sent as a SET after connecting.
_POOLED = "-pooler" in settings.database_url
if _CONNECT_ARGS and not _POOLED:
    _CONNECT_ARGS = {**_CONNECT_ARGS, "options": "-c jit=off"}
_db_log = logging.getLogger("bookvane.db")


def _jit_off_after_connect(target_engine) -> None:
    @event.listens_for(target_engine, "connect")
    def _set(dbapi_connection, _record):
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("SET jit = off")
        finally:
            cursor.close()
        dbapi_connection.commit()


def _time_new_connections(target_engine, label: str) -> None:
    """Log any new database connection that takes over a second to open, so slow connects show in the logs."""
    @event.listens_for(target_engine, "do_connect")
    def _start(dialect, conn_rec, cargs, cparams):
        conn_rec.info["connect_started"] = time.monotonic()

    @event.listens_for(target_engine, "connect")
    def _done(dbapi_connection, conn_rec):
        took = time.monotonic() - conn_rec.info.pop("connect_started", time.monotonic())
        if took > 1:
            _db_log.warning("slow database connect (%s pool): %.1f s", label, took)


# Writes are rare and must not fail because the tab sat idle, so they ping each connection before use; the ping also
# recycles anything older than Neon's idle suspend.
engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_recycle=240,
    connect_args=_CONNECT_ARGS,
    hide_parameters=True,          # an error in the log never shows what was typed
)
_time_new_connections(engine, "write")
if _CONNECT_ARGS and _POOLED:
    _jit_off_after_connect(engine)

SessionLocal = sessionmaker(bind=engine)

# Reads are many and cheap to repeat, so they skip the ping: connections are recycled before Neon's idle suspend can
# drop them, and a read whose connection died is retried once (ReadSession). They also need no BEGIN/ROLLBACK round
# trips, so they run on an autocommit connection from their own pool.
_read_engine = create_engine(
    settings.database_url,
    pool_recycle=240,
    connect_args=_CONNECT_ARGS,
    hide_parameters=True,          # an error in the log never shows what was typed
)
_time_new_connections(_read_engine, "read")
if _CONNECT_ARGS and _POOLED:
    _jit_off_after_connect(_read_engine)
read_engine = _read_engine.execution_options(isolation_level="AUTOCOMMIT")

# Only routes that never write or stream may use it. Exports stream with server-side cursors, and imports and
# every non-GET request keep ordinary transactions.
AUTOCOMMIT_READS = re.compile(
    r"^/(books(/\d+)?|autocomplete/[a-z/]+|me/(reading-capabilities|library|home|next-read|preferences|books"
    r"|library/\d+(/reading|/attempts)?|reading-attempts/[0-9a-fA-F-]+))$"
)


class ReadSession(Session):
    """A session for read-only requests: if the pooled connection was dropped, ask once more on a fresh one."""

    def execute(self, *args, **kwargs):
        try:
            return super().execute(*args, **kwargs)
        except (OperationalError, DisconnectionError) as error:
            if not (isinstance(error, DisconnectionError) or error.connection_invalidated):
                raise
            self.rollback()  # hands the dead connection back so the pool discards it
            return super().execute(*args, **kwargs)


class Base(DeclarativeBase):
    pass


def get_db(request: Request) -> Generator[Session, None, None]:
    reading = request.method == "GET" and AUTOCOMMIT_READS.match(request.url.path)
    db = ReadSession(bind=read_engine) if reading else SessionLocal()
    try:
        yield db
    finally:
        db.close()
