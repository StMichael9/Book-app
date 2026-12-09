# Handback: T85 club detail extras (branch codex/v3-club-detail-extras)

- `progress_summary.past_target`: sharing members at or past the club's current target (same `_club_next_checkpoint` target as the pulse, via `reached()`); null with no target; only present with `progress_summary`. The target is now worked out for every role (in memory); `found` is still fetched only when the summary shows or a moderator needs the pulse.
- `me.progress`: `{state, unit, value, total}` or null, for every member (shared or not). `_progress_by_book` now also returns `live` (the same pick the members list makes: a reading/paused attempt first, then the latest), from the rows it already loads. No new statement, no migration.
- `test_clubs.py` pins `me` exactly, so it now includes `"progress": None`.
- Tests: 7 new in `test_clubs_redesign_server.py` (past_target counts, null/absent cases, matches members list, not-sharing viewer, no current book, statement count). Focused club suites green except the known local-`.env` https test (`test_an_invite_link_is_a_32_byte_token...`).
