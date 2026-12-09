"""Club posts: one level of replies. A reply is a `club_posts` row with `parent_id` set (it copies the parent's anchor when it is made).

Additive and nullable: existing posts keep NULL, which means "a top-level post". Deleting a post removes its replies' rows with it.

Revision ID: b6e2d8f35a19
Revises: a4d9c2e81b67
"""
import sqlalchemy as sa
from alembic import op

revision = 'b6e2d8f35a19'
down_revision = 'a4d9c2e81b67'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column('club_posts', sa.Column('parent_id', sa.Integer(), sa.ForeignKey('club_posts.id', ondelete='CASCADE'), nullable=True))
    op.create_index('ix_club_posts_parent', 'club_posts', ['parent_id', 'id'])


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_index('ix_club_posts_parent', table_name='club_posts')
    op.drop_column('club_posts', 'parent_id')
