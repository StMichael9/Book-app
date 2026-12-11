"""Club posts can outlive their author's account: `user_id` becomes nullable with ON DELETE SET NULL (was NOT NULL, CASCADE).

A deleted post (or the post of a deleted account) that other members replied to is kept as a bodiless placeholder so the replies survive.

Downgrade: the detached rows (user_id NULL) are deleted first, since the old column cannot hold them; their replies go with them.

Revision ID: c7f1a4d92e58
Revises: b6e2d8f35a19
"""
import sqlalchemy as sa
from alembic import op

revision = 'c7f1a4d92e58'
down_revision = 'b6e2d8f35a19'
branch_labels = None
depends_on = None

FK = 'club_posts_user_id_fkey'


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_constraint(FK, 'club_posts', type_='foreignkey')
    op.alter_column('club_posts', 'user_id', existing_type=sa.UUID(), nullable=True)
    op.create_foreign_key(FK, 'club_posts', 'users', ['user_id'], ['id'], ondelete='SET NULL')


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("DELETE FROM club_posts WHERE user_id IS NULL")
    op.drop_constraint(FK, 'club_posts', type_='foreignkey')
    op.alter_column('club_posts', 'user_id', existing_type=sa.UUID(), nullable=False)
    op.create_foreign_key(FK, 'club_posts', 'users', ['user_id'], ['id'], ondelete='CASCADE')
