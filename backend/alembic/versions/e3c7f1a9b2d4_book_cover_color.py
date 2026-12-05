"""Books: the cover's main colour, for the book page header tint.

Additive and nullable (no rewrite). Filled once per book by data/cover_colors.py; NULL means "not worked out yet" and the page
shows plain paper.

Revision ID: e3c7f1a9b2d4
Revises: d2b8e5a47c10
"""
import sqlalchemy as sa
from alembic import op

revision = 'e3c7f1a9b2d4'
down_revision = 'd2b8e5a47c10'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column('books', sa.Column('cover_color', sa.String(length=7), nullable=True))


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column('books', 'cover_color')
