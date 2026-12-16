"""Patron ideas (pricing build, step 9; approved by Michael, 16 Dec): "What gets built next".

- `patron_ideas` (title, Michael's `position`, `active`): the list Patrons vote on; Michael writes it.
- `patron_votes` (idea, user; one vote per idea per Patron, upvote only).

Downgrade drops both.

Revision ID: c5f9d3e8a2b6
Revises: b4e8c2d7f5a1
"""
import sqlalchemy as sa
from alembic import op

revision = 'c5f9d3e8a2b6'
down_revision = 'b4e8c2d7f5a1'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        'patron_ideas',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('title', sa.String(length=140), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('active', sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_table(
        'patron_votes',
        sa.Column('idea_id', sa.Integer(), sa.ForeignKey('patron_ideas.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('user_id', sa.UUID(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table('patron_votes')
    op.drop_table('patron_ideas')
