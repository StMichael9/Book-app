import asyncio
import os
import logging
import time
from contextlib import asynccontextmanager, suppress
from urllib.parse import urlsplit

from fastapi import FastAPI, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session
from sqlalchemy import text
from sqlalchemy.exc import DisconnectionError, OperationalError, TimeoutError as PoolTimeoutError

from database import get_db, settings, SessionLocal
from observability import environment_name, init_sentry

from routes import books
from routes import authors as author_routes
from routes import catalogue
from routes import autocomplete
from routes import user_books
from routes import user_preferences
from routes import for_you as for_you_routes
from routes import discover as discover_routes
from routes import email_signups
from routes import library
from routes import reading
from routes import library_imports
from routes import events
from routes import profile
from routes import account as account_routes
from routes import seo
from routes import clubs as club_routes
from routes import billing as billing_routes
from routes import loans as loan_routes
from routes import welcome as welcome_routes
from routes import up_next
from routes import genres
from services import problems, real_visits

from auth.auth import router as auth_router


from fastapi_pagination import add_pagination
from fastapi.middleware.cors import CORSMiddleware

from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from rate_limit import limiter

@asynccontextmanager
async def app_lifespan(_app):
    # No scheduled worker or paid service. Readers cannot resume/access expired
    # staging even before this bounded physical cleanup gets an opportunity.
    if settings.reading_v3_enabled:
        from sqlalchemy.exc import SQLAlchemyError
        from services.library_imports.workflow import ImportWorkflow
        try:
            with SessionLocal.begin() as maintenance:
                maintenance.execute(text("SET LOCAL statement_timeout = '8s'"))
                maintenance.execute(text("SET LOCAL lock_timeout = '1s'"))
                if maintenance.scalar(text("SELECT to_regclass('library_import_runs') IS NOT NULL")) and maintenance.scalar(text("SELECT pg_try_advisory_xact_lock(513005,3)")):
                    ImportWorkflow(maintenance).cleanup()
        except SQLAlchemyError:
            logging.getLogger(__name__).warning("Import staging cleanup deferred; next import activity can retry.")
    if settings.catalogue_worker_enabled:                  # off in tests, like the worker below
        from services import pick_index
        pick_index.refresh_in_background()                 # the server starts at once; a reader who is first waits for this build
    worker = None
    if settings.catalogue_worker_enabled:
        from services.catalogue_queue import run_worker
        worker = asyncio.create_task(run_worker(SessionLocal))
    yield
    if worker is not None:
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker


# Error reporting starts only when SENTRY_DSN is set; with no key nothing is initialised and nothing is sent.
init_sentry(settings.sentry_dsn, environment_name(settings))

app = FastAPI(lifespan=app_lifespan)


class PrivateQueryLogFilter(logging.Filter):
    """Keep what a reader typed or filtered by out of the access log: the page asked for stays, everything after the "?" goes.
    The Privacy page says so."""

    def filter(self, record):
        if isinstance(record.args, tuple) and len(record.args) == 5:
            client, method, target, protocol, status = record.args
            if isinstance(target, str) and "?" in target:
                record.args = (client, method, target.split("?", 1)[0], protocol, status)
        return True


access_logger = logging.getLogger("uvicorn.access")
if not any(isinstance(item, PrivateQueryLogFilter) for item in access_logger.filters):
    access_logger.addFilter(PrivateQueryLogFilter())

def _parse_cors_origins() -> list[str]:
    configured_origins = os.getenv("CORS_ORIGINS", "http://localhost:5173" if settings.is_dev else "")
    origins = [origin.strip() for origin in configured_origins.split(",") if origin.strip()]
    if not settings.is_dev:
        if not origins:
            raise ValueError("Production CORS_ORIGINS must explicitly list HTTPS frontend origins")
        for origin in origins:
            parsed = urlsplit(origin)
            if (parsed.scheme != "https" or not parsed.hostname or "*" in origin
                    or parsed.username is not None or parsed.password is not None
                    or parsed.path or parsed.query or parsed.fragment
                    or any(character.isspace() for character in origin)):
                raise ValueError("Production CORS_ORIGINS must contain exact HTTPS origins, not wildcards or URLs with paths")
    return origins


app.add_middleware(library_imports.ImportBodyLimit)
app.add_middleware(real_visits.TurnAwayRobot)         # inside CORS, so a refusal still reaches the page as a refusal
app.add_middleware(
    CORSMiddleware,
    allow_origins=_parse_cors_origins(),
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "PUT", "PATCH"],
    allow_headers=["*"],
)


@app.middleware("http")
async def enforce_write_origin(request: Request, call_next):
    # Cross-site production cookies need SameSite=None. CORS alone does not
    # prevent a third-party form from sending a credentialed write request.
    if not settings.is_dev and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        if request.headers.get("origin") not in _parse_cors_origins():
            return JSONResponse(status_code=403, content={"detail": "Untrusted request origin"})
    response = await call_next(request)
    if request.url.path.startswith("/me/"):
        response.headers["Cache-Control"] = "private, no-store"
    if request.url.path.startswith("/u/"):
        response.headers["X-Robots-Tag"] = "noindex, nofollow"     # public profiles stay out of search engines
    return response

SLOW_REQUEST_SECONDS = 2.0
slow_logger = logging.getLogger("bookvane.slow")


def _note_problem(request: Request, status: int) -> None:
    """Counts a server error by the place it happened in, and saves problems that waited for the database. Health checks do neither:
    they run all the time and must never wake the database."""
    if request.url.path in ("/livez", "/health"):
        return
    if status >= 500 and real_visits.is_person(request.headers.get("user-agent"), request.client.host if request.client else None):
        route = request.scope.get("route")
        problems.record("server_error", problems.place_of(getattr(route, "path", "")))
    else:
        problems.save_soon()


@app.middleware("http")
async def log_slow_requests(request: Request, call_next):
    # One line per request slower than the threshold: method, path template, status, milliseconds. No ids, query or body.
    started = time.perf_counter()
    status = 500
    try:
        response = await call_next(request)
        status = response.status_code
        return response
    finally:
        elapsed = time.perf_counter() - started
        _note_problem(request, status)
        if elapsed > SLOW_REQUEST_SECONDS:
            route = request.scope.get("route")
            slow_logger.warning("slow request %s %s %s %dms", request.method, getattr(route, "path", "unmatched"), status, elapsed * 1000)

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


# When the database can't be reached (paused, out of quota, restarting) say so plainly, so the site can show
# its "we're having trouble" banner instead of a generic failure. Registered per class, so CORS headers still apply.
async def database_unavailable(_request: Request, error: Exception):
    logging.getLogger(__name__).error("Database unavailable: %s", type(error).__name__)
    return JSONResponse(
        status_code=503,
        content={"detail": {"code": "service_unavailable", "message": "Bookvane is temporarily unavailable."}},
        headers={"Retry-After": "30"},
    )

for _database_error in (OperationalError, DisconnectionError, PoolTimeoutError):
    app.add_exception_handler(_database_error, database_unavailable)

app.include_router(books.router)
app.include_router(author_routes.router)
app.include_router(catalogue.router)
app.include_router(autocomplete.router)
app.include_router(auth_router)
app.include_router(user_books.router)
app.include_router(user_preferences.router)
app.include_router(for_you_routes.router)
app.include_router(discover_routes.router)
app.include_router(email_signups.router)
app.include_router(library.router)
app.include_router(reading.router)
app.include_router(library_imports.router)
app.include_router(events.router)
app.include_router(profile.router)
app.include_router(account_routes.router)
app.include_router(seo.router)
app.include_router(club_routes.router)
app.include_router(billing_routes.router)
app.include_router(loan_routes.router)
app.include_router(loan_routes.public)
app.include_router(welcome_routes.router)
app.include_router(up_next.router)
app.include_router(genres.router)
app.include_router(library_imports.sources_router)

# Enable fastapi-pagination for the entire FastAPI application.
add_pagination(app)

@app.get("/livez")
def liveness():
    # Render's health check (every few seconds) uses this. It must never touch the database: a query every few
    # seconds stops Neon from ever suspending and burns the monthly compute allowance.
    return {"status": "ok"}


# The site's outage banner ("Check again") uses this to see whether the database is back. Not for automated pings.
@app.get("/health")
def health_check(db: Session = Depends(get_db)):
    db.execute(text("SELECT 1"))
    return {"status": "ok", "database": "connected"}
