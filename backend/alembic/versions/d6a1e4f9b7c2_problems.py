"""The problem list on the admin page (approved by Michael, 1 Jan 2027).

- `problems`: one row per kind and place, never per reader: first and last seen, when it opened, was looked into and was emailed.
- `problem_days`: how often it happened on each day.

No reader, address, device, search words or titles. Downgrade drops both.

Revision ID: d6a1e4f9b7c2
Revises: c5f9d3e8a2b6
"""
import sqlalchemy as sa
from alembic import op

revision = 'd6a1e4f9b7c2'
down_revision = 'c5f9d3e8a2b6'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        'problems',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('kind', sa.String(length=20), nullable=False),
        sa.Column('place', sa.String(length=20), nullable=False),
        sa.Column('first_seen', sa.DateTime(timezone=True), nullable=False),
        sa.Column('last_seen', sa.DateTime(timezone=True), nullable=False),
        sa.Column('opened_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('looked_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('told_at', sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint('kind', 'place', name='uq_problem_kind_place'),
    )
    op.create_table(
        'problem_days',
        sa.Column('problem_id', sa.Integer(), sa.ForeignKey('problems.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('day', sa.Date(), primary_key=True),
        sa.Column('count', sa.Integer(), nullable=False),
    )


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table('problem_days')
    op.drop_table('problems')
