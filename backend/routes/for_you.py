from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from auth.dependencies import get_current_user
from database import get_db
from models import User
from rate_limit import limiter
from services import for_you as service

router = APIRouter()


@router.post("/me/taste", response_model=service.TasteResult)
@limiter.limit("30/minute")
def save_taste(request: Request, data: service.TasteRequest, current_user: User = Depends(get_current_user),
               db: Session = Depends(get_db)):
    """Adds the books a reader tapped in onboarding. Idempotent; private (never a shelf, never shown to anyone)."""
    return service.save_taste(db, current_user.id, data.book_ids)


@router.get("/me/for-you", response_model=service.ForYouResult)
@limiter.limit("60/minute")
def for_you(request: Request, limit: int = Query(20, ge=1, le=40), current_user: User = Depends(get_current_user),
            db: Session = Depends(get_db)):
    return service.for_you(db, current_user.id, limit)
