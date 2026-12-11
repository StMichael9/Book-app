from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from auth.dependencies import get_current_user_optional
from database import get_db
from models import User
from rate_limit import limiter
from services import discover as service

router = APIRouter()

GUEST_CACHE = "public, max-age=300"
PERSONAL_CACHE = "private, no-store"


@router.get("/discover")
@limiter.limit("60/minute")
def get_discover(request: Request, current_user: User | None = Depends(get_current_user_optional), db: Session = Depends(get_db)):
    """Shelves of books. A guest sees the same four everyone does (cacheable); a signed-in reader sees shelves built from their taste
    (never cached by a shared cache). Each shelf carries the `/books` query its "See all" opens; the API sends keys and data, never copy."""
    body, shared = service.discover(db, current_user.id if current_user is not None else None)
    # Whether this answer was made for a signed-in account (an expired token reads as none): the page asks again only when it is not.
    body = {**body, "reader": current_user is not None}
    headers = {"Cache-Control": GUEST_CACHE, "Vary": "Cookie"} if shared else {"Cache-Control": PERSONAL_CACHE}
    return JSONResponse(content=body, headers=headers)
