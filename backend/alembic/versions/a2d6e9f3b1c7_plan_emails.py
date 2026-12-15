"""Pricing build, emails (15 Dec): a log so each plan email is sent once, and the club reminder opt-out.

- `email_log` (kind, unique key, user id SET NULL, sent_at): purchase confirmations, yearly renewal notices, the yearly reminder to every
  subscriber, and club meeting and checkpoint reminders.
- `users.club_reminder_emails` (default true): a member turns club reminders off with the link in any of them.

Downgrade drops both.

Revision ID: a2d6e9f3b1c7
Revises: f1c4d8e2a6b9
"""
import sqlalchemy as sa
from alembic import op

revision = 'a2d6e9f3b1c7'
down_revision = 'f1c4d8e2a6b9'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column('users', sa.Column('club_reminder_emails', sa.Boolean(), nullable=False, server_default=sa.true()))
    op.create_table(
        'email_log',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('kind', sa.String(length=20), nullable=False),
        sa.Column('key', sa.Text(), nullable=False, unique=True),
        sa.Column('user_id', sa.UUID(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('sent_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table('email_log')
    op.drop_column('users', 'club_reminder_emails')
