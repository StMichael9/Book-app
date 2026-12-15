"""Club plans (15 Dec): Club Large, and club sizes that follow the plan.

- `entitlements.kind` may be 'club_large' (a club plan with no member limit); both club kinds carry a club_id.
- `clubs.member_limit` becomes nullable: NULL means "the plan's limit" (free 10, Club Plus 100, Club Large none). An owner's own size is one
  of the plan's sizes, 2 to 1000. Clubs left at the old top size (25) become NULL. No server default: a new club takes its plan's limit.

Downgrade: NULL goes back to 25 and the old check returns; it stops with a clear error if a club holds a size above 25, or an entitlement
is a Club Large (cancel or move it first).

Revision ID: e3b7a91c4d20
Revises: d8a3e5c71f24
"""
import sqlalchemy as sa
from alembic import op

revision = 'e3b7a91c4d20'
down_revision = 'd8a3e5c71f24'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_constraint('ck_entitlement_kind', 'entitlements', type_='check')
    op.create_check_constraint('ck_entitlement_kind', 'entitlements', "kind IN ('patron', 'club_plus', 'club_large')")
    op.drop_constraint('ck_entitlement_club', 'entitlements', type_='check')
    op.create_check_constraint('ck_entitlement_club', 'entitlements', "(kind IN ('club_plus', 'club_large')) = (club_id IS NOT NULL)")
    op.drop_constraint('ck_club_member_limit', 'clubs', type_='check')
    op.alter_column('clubs', 'member_limit', existing_type=sa.Integer(), nullable=True, server_default=None)
    op.execute("UPDATE clubs SET member_limit = NULL WHERE member_limit = 25")
    op.create_check_constraint('ck_club_member_limit', 'clubs', 'member_limit IS NULL OR member_limit BETWEEN 2 AND 1000')


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5s'")
    conn = op.get_bind()
    if conn.execute(sa.text("SELECT 1 FROM clubs WHERE member_limit > 25 LIMIT 1")).first():
        raise RuntimeError("A club has a size above 25; set it to 25 or less before downgrading")
    if conn.execute(sa.text("SELECT 1 FROM entitlements WHERE kind = 'club_large' LIMIT 1")).first():
        raise RuntimeError("A Club Large entitlement exists; cancel or move it before downgrading")
    op.drop_constraint('ck_club_member_limit', 'clubs', type_='check')
    op.execute("UPDATE clubs SET member_limit = 25 WHERE member_limit IS NULL")
    op.alter_column('clubs', 'member_limit', existing_type=sa.Integer(), nullable=False, server_default='25')
    op.create_check_constraint('ck_club_member_limit', 'clubs', 'member_limit BETWEEN 2 AND 25')
    op.drop_constraint('ck_entitlement_club', 'entitlements', type_='check')
    op.create_check_constraint('ck_entitlement_club', 'entitlements', "(kind = 'club_plus') = (club_id IS NOT NULL)")
    op.drop_constraint('ck_entitlement_kind', 'entitlements', type_='check')
    op.create_check_constraint('ck_entitlement_kind', 'entitlements', "kind IN ('patron', 'club_plus')")
