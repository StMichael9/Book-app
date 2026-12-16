"""Plan endings (pricing build, step 10; 15 Dec): a club's plan outlives its payer's account, and a deleted club keeps its billing history.

- `entitlements.user_id` becomes nullable with ON DELETE SET NULL: when the reader who pays for a club deletes their account, the club
  keeps its plan to the end of the period already paid for (it is set to cancel then); the row stays without a user.
- `fk_entitlements_club` becomes ON DELETE SET NULL (was RESTRICT): deleting a club cancels its plan at once and keeps the record.
- `ck_entitlement_club`: a Patron row has no club; a club row has its club, unless it is cancelled (its club deleted).

Downgrade: rows without a user or without a club are removed (they belong to a deleted account or club), then the old rules return.

Revision ID: b4e8c2d7f5a1
Revises: a2d6e9f3b1c7
"""
import sqlalchemy as sa
from alembic import op

revision = 'b4e8c2d7f5a1'
down_revision = 'a2d6e9f3b1c7'
branch_labels = None
depends_on = None

CLUB_RULE = "(kind = 'patron' AND club_id IS NULL) OR (kind IN ('club_plus', 'club_large') AND (club_id IS NOT NULL OR status = 'canceled'))"


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_constraint('entitlements_user_id_fkey', 'entitlements', type_='foreignkey')
    op.alter_column('entitlements', 'user_id', existing_type=sa.UUID(), nullable=True)
    op.create_foreign_key('entitlements_user_id_fkey', 'entitlements', 'users', ['user_id'], ['id'], ondelete='SET NULL')
    op.drop_constraint('fk_entitlements_club', 'entitlements', type_='foreignkey')
    op.create_foreign_key('fk_entitlements_club', 'entitlements', 'clubs', ['club_id'], ['id'], ondelete='SET NULL')
    op.drop_constraint('ck_entitlement_club', 'entitlements', type_='check')
    op.create_check_constraint('ck_entitlement_club', 'entitlements', CLUB_RULE)


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("DELETE FROM entitlements WHERE user_id IS NULL OR (kind <> 'patron' AND club_id IS NULL)")
    op.drop_constraint('ck_entitlement_club', 'entitlements', type_='check')
    op.create_check_constraint('ck_entitlement_club', 'entitlements', "(kind IN ('club_plus', 'club_large')) = (club_id IS NOT NULL)")
    op.drop_constraint('fk_entitlements_club', 'entitlements', type_='foreignkey')
    op.create_foreign_key('fk_entitlements_club', 'entitlements', 'clubs', ['club_id'], ['id'], ondelete='RESTRICT')
    op.drop_constraint('entitlements_user_id_fkey', 'entitlements', type_='foreignkey')
    op.alter_column('entitlements', 'user_id', existing_type=sa.UUID(), nullable=False)
    op.create_foreign_key('entitlements_user_id_fkey', 'entitlements', 'users', ['user_id'], ['id'], ondelete='CASCADE')
