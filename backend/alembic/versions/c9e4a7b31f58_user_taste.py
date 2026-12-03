"""Private taste signal: the books a reader tapped in onboarding ("books you've enjoyed").

Additive: one new table, no change to existing ones. Never shown publicly and never a shelf entry. Rows go with the reader (ON DELETE
CASCADE) and with the book.

Revision ID: c9e4a7b31f58
Revises: b7c3f5a91d24
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = 'c9e4a7b31f58'
down_revision = 'b7c3f5a91d24'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        'user_taste',
        sa.Column('user_id', postgresql.UUID(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('book_id', sa.Integer(), sa.ForeignKey('books.id', ondelete='CASCADE'), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint('user_id', 'book_id', name='pk_user_taste'),
    )
    op.create_index('ix_user_taste_book_id', 'user_taste', ['book_id'])


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_index('ix_user_taste_book_id', table_name='user_taste')
    op.drop_table('user_taste')
