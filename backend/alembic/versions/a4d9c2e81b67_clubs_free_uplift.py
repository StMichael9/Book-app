"""Clubs free uplift: a vote deadline, who made a checkpoint and when, and one pinned post per club book.

Additive and nullable, so nothing is rewritten. Existing checkpoints keep NULL `created_at`/`created_by` (they never light the "something new"
dot on release day); only rows made afterwards get `now()`.

Revision ID: a4d9c2e81b67
Revises: e3c7f1a9b2d4
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = 'a4d9c2e81b67'
down_revision = 'e3c7f1a9b2d4'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column('clubs', sa.Column('vote_closes_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('club_checkpoints', sa.Column('created_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('club_checkpoints', sa.Column('created_by', postgresql.UUID(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True))
    op.alter_column('club_checkpoints', 'created_at', server_default=sa.text('now()'))      # new rows only: existing ones stay NULL
    op.add_column('club_posts', sa.Column('pinned_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('club_posts', sa.Column('pinned_by', postgresql.UUID(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True))
    op.create_index('uq_club_posts_one_pin', 'club_posts', ['club_book_id'], unique=True, postgresql_where=sa.text('pinned_at IS NOT NULL'))


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_index('uq_club_posts_one_pin', table_name='club_posts')
    op.drop_column('club_posts', 'pinned_by')
    op.drop_column('club_posts', 'pinned_at')
    op.drop_column('club_checkpoints', 'created_by')
    op.drop_column('club_checkpoints', 'created_at')
    op.drop_column('clubs', 'vote_closes_at')
