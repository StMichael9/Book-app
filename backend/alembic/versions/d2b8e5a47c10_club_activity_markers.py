"""Clubs: who and when for the "something new" dot.

Additive and nullable (no rewrite): `club_meetings.updated_at` / `updated_by` are set when a meeting is edited, and `club_books.created_by`
when a book is added or a vote closes, so a member's own changes never light their own dot. Existing rows keep NULL, which counts as "not
changed since" (meetings) or "by someone else" (books, as before).

Revision ID: d2b8e5a47c10
Revises: c9e4a7b31f58
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = 'd2b8e5a47c10'
down_revision = 'c9e4a7b31f58'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column('club_meetings', sa.Column('updated_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('club_meetings', sa.Column('updated_by', postgresql.UUID(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True))
    op.add_column('club_books', sa.Column('created_by', postgresql.UUID(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True))


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column('club_books', 'created_by')
    op.drop_column('club_meetings', 'updated_by')
    op.drop_column('club_meetings', 'updated_at')
