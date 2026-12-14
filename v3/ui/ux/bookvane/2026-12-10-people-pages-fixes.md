# People and pages fixes: You, Settings, Up next (10 Dec 2026)

Branch `ui/v3-people-pages-fixes`. Batch C2 of the 10 Dec signed-in audit (findings 8, 9, 10). Item 1 (names) is not in this branch.

- **You page:** the @handle is its own muted line above "Reading since {year}" (also on public profiles). Edit profile and New list are Button-block secondary buttons.
- **Settings** is on the Settings shape: title, a profile row (name or @handle, "Your name · seen in your clubs", opens Edit profile), then Reading, Email, Appearance and Your data as h2 plus rows, then Sign out and Delete account (danger) as text buttons. The email switch is the Switch block in its row. Theme is a ChipChoiceGroup. The old `.bv-account-*`, `.bv-tips-*` and `.bv-theme-*` styles are gone.
- **Home, Up next:** no visible rank (BookCard has no corner placement for it), so every tile shows title then author. The line under the row ("Suggested from your shelf", "Pinned by you · n of 5", a chip's count) is the subline under the "Up next" heading.
- Tests updated: the profile line, the Settings headings and rows, the Delete account placement, and the Up next rank and subline.
