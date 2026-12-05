# Note: authors stored with a bare Open Library key

Production stores author keys as `/authors/OL123A` (52,724 rows on 2 Dec 2026). Eleven authors added by reader picks before this
fix hold the bare form `OL123A`, because Open Library's search results give bare keys.

From this change on, every writer (`catalogue_gate.promote`, `stage_batch.load_batch`) stores the `/authors/...` form and reuses an
existing author found under either form, so no new duplicates are made. The eleven existing rows are NOT changed here.

To list them (read-only):

    SELECT id, source_id, name FROM authors WHERE source_id ~ '^OL[0-9]+A$' ORDER BY id;

The catalogue clean-up batch can merge each into the `/authors/` row of the same key, or rename its key to the stored form when
no such row exists. Nothing links them until then, so a book loaded against one of them is attached to that existing row.
