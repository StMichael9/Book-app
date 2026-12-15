"""Pricing build, checkout (15 Dec): proof of consent and founding prices.

- `billing_consents`: one row per subscription bought, with what the buyer agreed to (plan, interval, amount, trial, founding, the Terms
  version) and when (launch rules D9: kept at least three years, so the user id becomes NULL when the account is deleted).
- `entitlements.founding`: true while a subscription carries a founding price (the first 20 clubs, the first 50 Patrons).

Downgrade drops both.

Revision ID: f1c4d8e2a6b9
Revises: e3b7a91c4d20
"""
import sqlalchemy as sa
from alembic import op

revision = 'f1c4d8e2a6b9'
down_revision = 'e3b7a91c4d20'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column('entitlements', sa.Column('founding', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table(
        'billing_consents',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('user_id', sa.UUID(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('stripe_subscription_id', sa.Text(), nullable=False, unique=True),
        sa.Column('product', sa.String(length=10), nullable=False),
        sa.Column('interval', sa.String(length=5), nullable=True),
        sa.Column('amount', sa.Integer(), nullable=True),
        sa.Column('currency', sa.String(length=3), nullable=True),
        sa.Column('trial_days', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('founding', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('terms_version', sa.String(length=40), nullable=False),
        sa.Column('terms_accepted', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('consented_at', sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table('billing_consents')
    op.drop_column('entitlements', 'founding')
