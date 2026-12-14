"""Profile "Your bookcase": one hidden list per reader (`reading_lists.kind = 'bookcase'`), pinned books, and a switch for "reading now".

- `reading_lists.kind`: 'list' (default) or 'bookcase'; a partial unique index allows one bookcase per user.
- `reading_list_items.pinned` (bool, default false) and `pinned_at` (when it was pinned; the pinned books are shown in that order).
- `users.show_reading_now` (bool, default true).

Downgrade: the bookcase lists (and, by cascade, their items) are deleted first, then the columns are dropped.

Revision ID: d8a3e5c71f24
Revises: c7f1a4d92e58
"""
import sqlalchemy as sa
from alembic import op

revision = 'd8a3e5c71f24'
down_revision = 'c7f1a4d92e58'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column('reading_lists', sa.Column('kind', sa.String(length=16), nullable=False, server_default='list'))
    op.create_check_constraint('ck_reading_list_kind', 'reading_lists', "kind IN ('list','bookcase')")
    op.create_index('uq_reading_list_bookcase', 'reading_lists', ['user_id'], unique=True, postgresql_where=sa.text("kind = 'bookcase'"))
    op.add_column('reading_list_items', sa.Column('pinned', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column('reading_list_items', sa.Column('pinned_at', sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint('ck_reading_list_item_pinned', 'reading_list_items', "pinned = (pinned_at IS NOT NULL)")
    op.add_column('users', sa.Column('show_reading_now', sa.Boolean(), nullable=False, server_default=sa.true()))


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column('users', 'show_reading_now')
    op.drop_constraint('ck_reading_list_item_pinned', 'reading_list_items', type_='check')
    op.drop_column('reading_list_items', 'pinned_at')
    op.drop_column('reading_list_items', 'pinned')
    op.execute("DELETE FROM reading_lists WHERE kind = 'bookcase'")
    op.drop_index('uq_reading_list_bookcase', table_name='reading_lists')
    op.drop_constraint('ck_reading_list_kind', 'reading_lists', type_='check')
    op.drop_column('reading_lists', 'kind')
