---
name: Bookvane
description: A calm, private reading home on ivory paper, framed by bookcloth at its two front doors, with book spines as the shared unit.
colors:
  paper: "#f3eee3"
  sheet: "#fdfaf3"
  raised: "#ffffff"
  ink: "#1f2a24"
  muted: "#5d665f"
  line: "#e2dccd"
  control: "#7e8c80"
  green: "#28513f"
  on-green: "#fffdf5"
  soft: "#e6e9dd"
  rust: "#9c432d"
  danger: "#9b2f32"
  band: "#28513f"
  on-band: "#f6efdf"
  band-muted: "#c9d6c4"
  paper-dark: "#16130f"
  sheet-dark: "#2f2a23"
  raised-dark: "#3b352c"
  ink-dark: "#f0e9dc"
  muted-dark: "#bdb3a3"
  line-dark: "#3f382f"
  control-dark: "#8c867d"
  green-dark: "#b9d3bf"
  on-green-dark: "#14201a"
  soft-dark: "#463f35"
  rust-dark: "#d9826c"
  danger-dark: "#f0a39e"
  band-dark: "#1d3a2d"
  on-band-dark: "#efe7d6"
  band-muted-dark: "#a9bfae"
  cloth-green: "#28513f"
  cloth-rust: "#9c432d"
  cloth-ink-blue: "#2f4a6b"
  cloth-mustard: "#b8862b"
  cloth-plum: "#6b3f5e"
  cloth-sage: "#5f7d66"
  cloth-ink-light: "#fffdf5"
  cloth-ink-white: "#ffffff"
  cloth-ink-dark: "#1a251f"
typography:
  display:
    fontFamily: "Bookvane Caslon, Georgia, serif"
    fontSize: "clamp(2.25rem, 6vw, 3.5rem)"
    fontWeight: 400
    lineHeight: 1.05
  page:
    fontFamily: "Bookvane Caslon, Georgia, serif"
    fontSize: "clamp(2rem, 5vw, 2.75rem)"
    fontWeight: 400
    lineHeight: 1.08
  section:
    fontFamily: "Bookvane Caslon, Georgia, serif"
    fontSize: "clamp(1.75rem, 3.5vw, 2.125rem)"
    fontWeight: 400
    lineHeight: 1.1
  title:
    fontFamily: "Bookvane Caslon, Georgia, serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.25
  body:
    fontFamily: "Bookvane Sans, Segoe UI, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Bookvane Sans, Segoe UI, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.3
  helper:
    fontFamily: "Bookvane Sans, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  cover: "4px"
  surface: "16px"
  pill: "999px"
  full: "50%"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "10": "40px"
  "12": "48px"
  "16": "64px"
components:
  button-primary:
    backgroundColor: "{colors.green}"
    textColor: "{colors.on-green}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 24px"
    height: "48px"
  button-primary-compact:
    backgroundColor: "{colors.green}"
    textColor: "{colors.on-green}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "40px"
  button-secondary:
    backgroundColor: "{colors.soft}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 24px"
    height: "48px"
  button-text:
    backgroundColor: "transparent"
    textColor: "{colors.green}"
    typography: "{typography.label}"
    padding: "0 8px"
    height: "44px"
  button-icon:
    backgroundColor: "{colors.soft}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    size: "44px"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.danger}"
    typography: "{typography.label}"
  button-danger-confirm:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.on-green}"
    rounded: "{rounded.pill}"
    height: "48px"
  button-on-band:
    backgroundColor: "{colors.on-band}"
    textColor: "{colors.band}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    height: "48px"
  chip:
    backgroundColor: "{colors.soft}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "40px"
  chip-selected:
    backgroundColor: "{colors.green}"
    textColor: "{colors.on-green}"
  tab:
    backgroundColor: "{colors.soft}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
  tab-selected:
    backgroundColor: "{colors.green}"
    textColor: "{colors.on-green}"
  text-field:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.pill}"
    padding: "0 20px"
    height: "48px"
  list-row:
    textColor: "{colors.ink}"
    padding: "8px 0"
    height: "56px"
  book-cover:
    backgroundColor: "{colors.soft}"
    rounded: "{rounded.cover}"
  book-card-wide:
    backgroundColor: "{colors.sheet}"
    rounded: "{rounded.surface}"
    padding: "16px"
  sheet:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.surface}"
    padding: "24px"
    width: "480px"
  sheet-list:
    width: "640px"
  menu:
    backgroundColor: "{colors.sheet}"
    rounded: "{rounded.surface}"
    padding: "8px"
    width: "220px"
  avatar:
    backgroundColor: "{colors.cloth-green}"
    textColor: "{colors.cloth-ink-light}"
    rounded: "{rounded.full}"
    size: "40px"
  switch:
    backgroundColor: "{colors.soft}"
    rounded: "{rounded.pill}"
    width: "52px"
    height: "32px"
  switch-on:
    backgroundColor: "{colors.green}"
  band:
    backgroundColor: "{colors.band}"
    textColor: "{colors.on-band}"
---

# Design System: Bookvane

**Status:** direction E ("Cloth Frames"), chosen by Michael on 14 Nov 2026. **Locked on 7 Dec 2026**: 13 building blocks, 5 page shapes and one motion system (the Profile page, its shape and three pieces were added on 13 Dec 2026, each approved by Michael), each approved by Michael. Every page is built from these pieces. A new block, a new page shape, a new value or a new reader-facing option needs his approval first. The admin gallery at `/admin/blocks` shows every block in every state, in light and dark.

## Overview

**Creative North Star: "Cloth Frames"**

Bookvane is a reading home printed on ivory paper, bound in green cloth at its two front doors. The page is quiet:
- warm ivory grounds and a deep green-black ink
- sections on soft sheets one step lighter than the page
- one green for the action that matters

The only saturated material is bookcloth. A full-width cloth band frames the top of the three reading tabs, Home, Discover and My Books, the places a reader comes back to. Everywhere else, and behind every cover, is paper.

The shared unit is the book. A book with artwork sits in a 2:3 frame. A book without artwork becomes a typographic jacket in bookcloth with a spine stripe. The cloth jacket always paints first, and the artwork fades in over it, so nothing jumps and nothing is ever grey. A book's own colours are never competed with: no cover ever sits on cloth.

Libre Caslon Display carries headings and book titles at large, generous sizes with tight leading. Source Sans carries everything a reader reads closely or acts on. Controls are pills. Light and dark share every rule. Dark mode is warm ink-brown in three surface steps, with the cloth deepened to a forest green.

**Key Characteristics:**
- Ivory paper (light) and warm ink-brown (dark), green-black ink.
- A bookcloth band at the top of the three reading tabs only: Home, Discover, My Books.
- Covers first: cloth jackets paint first, artwork reveals over them.
- One primary action per screen; everything else behind a menu or a tab.
- Pill controls on a 44px hit size, a rust focus ring on every control.
- Every value comes from a token; every piece is one shared block.

### Named Rules
**The Locked System Rule.** Pages are made only of the 13 blocks in the 5 shapes below. Every spacing, radius, size and timing is a `--bv-*` token, never a literal. Only `tokens.css` and the theme blocks of `bookvane.css` may give a custom property a literal value. `npm run lint:design` checks this, and a file's count of literal values may only go down. Screenshot tests guard each block and shape. A visual baseline changes only when Michael adds the `update-baselines` label to a pull request. No agent adds that label.

**The One Action Rule.** One primary button per screen. Everything else is a secondary or text button, or sits behind the ⋯ menu or a tab. No crowded pages.

## Colors

A paper-and-ink palette with one working green, a cloth band for the three reading tabs, a rust focus ring, and six bookcloth colours reserved for books and readers.

### Primary
- **Bookbinder Green** (`green`; pale sage `green-dark` in dark mode): the action colour.
  - Uses: filled primary buttons, text buttons, the selected chip and tab, the switch when on, progress fills.
  - `on-green` is the ivory label on it.
- **Soft** (`soft` / `soft-dark`): the quiet fill.
  - Uses: secondary and icon buttons, unselected chips and tabs, the switch when off, the progress track, loading bars, icon medallions.

### The Cloth Band
- **Band** (`band`, deepened to `band-dark` in dark mode): the full-width cloth at the top of Home, Discover and My Books. It holds the header, the greeting or page title, and on Discover the genre tabs and on My Books the shelf tabs.
- **On band** (`on-band`): text, the wordmark, the active nav link, the filled button and the selected tab on the band. Other controls on the band use on-band at 12% as their fill.
- **Band muted** (`band-muted`): secondary text and inactive nav links on the band (5.6:1 light, 6.3:1 dark).

### Secondary
- **Rust** (`rust` / `rust-dark`): the focus ring on every interactive element. It is a signal, never a fill. On the band the ring is `on-band`.

### Tertiary: Bookcloth
Six fixed cloths, the same in both themes: green, rust, ink blue, mustard, plum, sage. They dress coverless books, avatars and year-shelf spines by a stable hash, so a book wears the same cloth everywhere. Each cloth's ink is chosen by measured contrast, in the order warm light, white, dark: the first to reach 4.5:1.

### Neutral
- **Paper** (`paper` / `paper-dark`): the page ground, the header off the band, and the phone nav.
- **Sheet** (`sheet` / `sheet-dark`): sections, the wide book card, sheets, menus. In dark mode it sits 1.30:1 above the page.
- **Raised** (`raised` / `raised-dark`): the inside of text fields.
- **Ink** (`ink` / `ink-dark`): text, and the 3px baseline of the year shelf.
- **Muted** (`muted` / `muted-dark`): author lines, helper lines, details in rows (4.8:1 or more on every fill).
- **Line** (`line` / `line-dark`): row dividers and the hairline ring of a sheet.
- **Field border** (`field-border`): the 1px stroke of text fields and the switch when off (3:1 or more).
- **Danger** (`danger` / `danger-dark`): destructive actions and field errors.

### Named Rules
**The Cloth Frame Rule.** The cloth band appears at the top of the three reading tabs (Home, Discover, My Books), and nowhere else. It never fills a button, a card, a banner or a book page.

**The Paper Under Covers Rule.** A cover, jacket or spine never sits directly on the cloth band.

**The Bookcloth Rule.** Apart from the band, saturated colour belongs to books and readers. A book's `cover_color` may tint its own page as a soft wash. A dull or missing colour falls back to plain paper.

**The Measured Ink Rule.** Text on any cloth uses the first ink in the order warm light, white, dark that reaches 4.5:1. Never hand-pick an ink.

## Typography

**Display Font:** Bookvane Caslon (self-hosted Libre Caslon Display, 400; fallback Georgia, serif). Open Font Licence.
**Body Font:** Bookvane Sans (self-hosted Source Sans 3, 400–700; fallback Segoe UI, sans-serif).

**Character:** a classic book-face for names and titles, set large and tight, over a plain, warm humanist sans for everything a reader acts on. Caslon speaks; the sans works.

### Hierarchy
Tokens: `--bv-fs-display`, `--bv-fs-page`, `--bv-fs-section`, `--bv-fs-title`, `--bv-fs-body`, `--bv-fs-helper`. No other font sizes.
- **Display** (Caslon 400, clamp 36–56px, 1.05): the Home greeting and the book page title.
- **Page** (Caslon 400, clamp 32–44px, 1.08): page titles ("My Books", "Discover", a club's name).
- **Section** (Caslon 400, clamp 28–34px, 1.1): section heads ("Up next") and sheet titles.
- **Title** (Caslon 400, 17px, 1.25): book titles in cards, empty-state titles.
- **Body** (Source Sans 400, 16px, 1.5): running text, held to 65–70ch; row titles at 600.
- **Label** (Source Sans 600): buttons, chips, tabs, nav.
- **Helper** (Source Sans 400, 14px, 1.45): author lines, card meta, row details, field helper lines. Field labels use helper at 600.

Headings use `text-wrap: balance` and tracking of -0.01em.

### Named Rules
**The Caslon Floor Rule.** Caslon is never smaller than 17px, and never bold: the display cut has one weight. Anything smaller or heavier is Source Sans.

**The No Eyebrow Rule.** No small or uppercase label above a heading. The heading carries its own weight.

**The Word-Break Rule.** Headings and buttons wrap between words. Running text may break anywhere, so 200% text never overflows at 320px.

## Layout

- **Two widths:** the app column is 1120px; reading and settings columns are 680px.
- **Rhythm (named tokens):**

  | Token | Phone | From 900px |
  |---|---|---|
  | `--bv-gap-section` | 48px | 64px |
  | `--bv-gap-head` (heading to its content) | 16px | 16px |
  | `--bv-gap-item` (items in a grid or stack) | 16px | 24px |
  | `--bv-page-x` (side padding) | 20px | 40px |

  Every other gap is a step of the 4px scale (`--bv-space-1` to `--bv-space-16`).
- **Breakpoints:** 350px (small phones), 700px (the phone nav, bottom sheets, and the ⋯ menu as a sheet), 900px (the desktop header, desktop rhythm, wider grids).
- **Phones:** the fixed bottom nav stays, translucent over the page with a hairline on top (solid paper under reduced transparency). The page pads for it and the safe area.
- **Hit size:** every interactive part is at least 44px (`--bv-hit`). Compact controls are 40px tall, with a 44px hit area.

### Page shapes
Every page is one of six shapes (five approved by Michael on 7 Dec 2026, the Profile on 13 Dec 2026). Each lists its parts top to bottom.
- **Book** (a book page or the reading page):
  1. A bar: a back text button on the left, the ⋯ menu on the right.
  2. A hero: a wash of the book's `cover_color` (plain paper when it is missing or dull), the cover at size l (centred on phones), the title in Caslon page size, the author, and the state as a plain word.
  3. The main action area: the fore-edge with day ticks (no labels); the progress line ("started {date}" on the right); the field with the one primary button; quiet text actions.
  4. Sections, `--bv-gap-section` apart: Notes (3 rows, then "See all"), Your reading (5 history rows, then "See all"), and About this book (a chevron row, "Details, editions, page count").
  5. Everything else in ⋯, with "Remove from My Books" last in red.

  On desktop, the cover and identity sit in a 280px sticky column beside the content column.
- **List** (Home, My Books, Discover, the clubs list, search and author pages):
  - A page title (with one optional subline), then sections.
  - Each section has an h2, an optional "See all" or Edit text button, and one kind of content: a swipe row (snapping, with scroll padding), a grid (2 across on phones) or list rows.
  - No boxed sections: only Reading now keeps the wide card.
  - Header actions beyond one go in ⋯.
- **Profile** ("Your bookcase", approved by Michael 13 Dec 2026; the reader's own page and the public page `/u/{handle}` are the same page, the visitor's without the owner's controls):
  1. A top bar on phones in place of the logo bar. Own: the handle (a lock before it when private) on the left, and two icon buttons, Add (+) and Menu (≡). A visitor: Back, the handle and the ⋯ menu ("Share profile"). On desktop the bar is hidden and the same controls sit in the head.
  2. The head: the Avatar ring (80px; 150px on desktop) beside three counts ("{n} books", "{n} lists", "{n} read in {year}"), then the name in Caslon, the bio, and two quiet buttons (own: Edit profile, Share profile; a signed-out visitor: one green pill, "Start your own shelf"). From 900px the head is Instagram's: the avatar in a 240px column, the handle and buttons beside it, then the counts, name and bio.
  3. Lists as circles: a sideways row of ListBubbles. The owner sees every list (a small lock on private ones) and a last "New" circle; a visitor sees shared lists only.
  4. The bookcase: a hairline, the grid icon with "BOOKCASE", then the Bookcase, three covers to a shelf on phones and four on desktop, pinned favourites first. Pages of 30 load on scroll.
  5. A private profile is a card: the avatar (no ring), the name, a lock medallion and "This profile is private."
  6. There is **no band** on the Profile page (the Cloth Frame Rule stands); the ring is the only cloth on it.
- **Club:**
  1. A bar: back to Clubs, and ⋯ ("Leave club" last in red).
  2. A hero: the club-colour wash, a fan of up to 3 covers, the club name in Caslon, and the avatar stack with the member count.
  3. This week: the Reading now card, with the rust read-to mark on the fore-edge and the one primary, "Update my page".
  4. Next meeting: a date tile row, RSVP chips (Going, Maybe, Can't make it), and "Add to calendar" as a text button.
  5. Tabs: Discussion, Books, Members. "Pinned" posts come first in Discussion.

  The vote sits in the Books tab on phones, and in the right column beside the meeting on desktop.
- **Settings** (Settings, Favourite genres, Your reading data, Privacy, and the profile later):
  - A page title, a profile row, then groups, each a small h2 plus rows.
  - A row has a chevron, a value or a switch. A choice between a few options (Theme) uses chips.
  - Sign out, leaving and deleting come last, as text. Destructive actions are confirmed in a sheet.
- **Sheet** (every form and confirmation):
  - The grabber, the title in Caslon, an optional plain line, the fields, then one action bar.
  - A confirm sheet names the action, states the consequence, and is the only place for a filled danger button.

### Named Rules
**The No Crowding Rule.** One primary action per screen. Everything else goes behind the ⋯ menu or a tab. A row has one trailing element. A card has at most one action.

## Elevation & Depth

Surfaces separate by tone first. A sheet is one step lighter than the page (light) or 1.30:1 above it (dark), with a hairline ring in `line`.

### Shadow Vocabulary
- **Sheet** (`--bv-shadow-sheet`): a 1px `line` ring plus `0 1px 2px #3a2a1410, 0 2px 8px #3a2a140a` in light; the ring only in dark. For sections and the wide book card.
- **Lift** (`--bv-lift`; light `0 1px 2px #3a2a1412, 0 8px 24px #3a2a1414`, dark `0 10px 30px #0000005c`): sheets, menus and toasts.
- **Cover** (`--bv-shadow-cover`, `0 1px 2px #0002, 0 6px 16px #2a1a0a1f`): every cover and jacket.
- **Press:** a control scales to .97 and its fill deepens while pressed. No inset shadows.

### Named Rules
**The Sheets Not Boxes Rule.** Sections are sheets on paper. Hairlines appear only between rows and as a sheet's ring. A list of rows never sits in a card.

## Shapes

Three radii, and only three:
- **Cover** (`--bv-r-cover`, 4px): covers, jackets, loading bars and the progress edge.
- **Surface** (`--bv-r-surface`, 16px): sheets, menus, the wide book card, textareas and the top corners of phone sheets.
- **Pill** (`--bv-r-pill`, 999px): buttons, chips, tabs, text fields, the search field and the switch.

Avatars and the switch knob are round. Older 3px slots, 10px fields and 14px corners are design debt; they go as each page is rebuilt.

## Components

The 13 blocks live in `frontend/src/components/blocks/`, styled only by `blocks.css` and the tokens. Each is one shared component. A page never restyles one.

### Motion
**One system, two timings and one curve.** `--bv-dur-quick` (150ms) for taps and reveals, `--bv-dur-move` (300ms) for sheets and page changes, and `--bv-ease` (cubic-bezier(.2, .8, .2, 1)) for everything, exits included.
- **Tap:** on press, scale to .97 and change the fill, over quick.
- **Reveal** (cover art over cloth, a menu opening, a toast): opacity, plus a 4px rise for menus and toasts, over quick.
- **Move:**
  - On phones, sheets rise from the bottom edge.
  - On desktop, sheets fade in with an 8px rise.
  - A page change cross-fades while the new content rises 8px.
  - Cover-to-book uses a View Transition, at move.
- **Reduced motion:** opacity only, at quick. No movement, no scale, and the loading bars stop.

Nothing bounces, loops or pulses. The one exception is the loading bars, which breathe between .6 and 1 opacity over `--bv-dur-breathe` (1.2s).

### 1. Book Cover (signature)
- **Frame:** a 2:3 frame at four sizes: xs 44px (row thumbnail), s 72px, m 112px (grids), l 176px on phones and 260px on desktop (the book page).
- **Shape:** cover radius and the cover shadow.
- **No artwork:** the typographic jacket shows instead: a cloth tint by stable hash, a spine stripe, and the title in Caslon with the author above a hairline.
- **Save mark:** the one optional overlay, an icon button at the bottom right (36px visual, 44px hit).

### 2. Book Card
- **Tile:** a cover at m (s when compact), the title (Caslon title, 2 lines), the author (helper, muted, 1 line, 4px under the title), an optional meta line, and at most one action.
- **Wide:** for Reading now. A sheet with a 16px radius and 16px padding, holding a cover at s, the title, the author, the fore-edge progress (fine page lines, the part read inked green) and one action.
- **Links:** with no action, the cover and the title both open the book. With an action, only the title does.

### 3. List Row
- **Structure:** one tap target across a row at least 56px tall.
- **Leading:** a cover at xs, an avatar or a 24px icon.
- **Text:** the title in body 600 (1 line) and a detail in helper muted (up to 2 lines).
- **Trailing:** a chevron (it opens something), one compact button, a quiet value or a switch. Never two.
- **Dividers:** a 1px `line` divider inset to the text. No card behind rows.

### 4. Button
Four kinds and one tone. Default 48px tall; compact 40px tall with a 44px hit area, for use inside cards and rows.
- **Primary:** green fill, ivory label. One per screen.
- **Secondary:** soft fill, ink label.
- **Text:** no fill, green 600, padded to 44px. No underline.
- **Icon:** a 44px round button, soft or clear, always with an accessible name.
- **Danger:** red text, on a text or secondary button. It is filled only on the final confirm in a sheet.
- **On the band:** the same kinds with the band tokens (ivory primary with band-green label; others ivory at 12%).
- **States:** hover deepens the fill; focus is the rust ring; disabled is soft with a muted label; busy keeps focus and ignores a second press.

### 5. Chip
Filters and one-of choices, never actions.
- **Look:** soft pills 40px tall (44px hit) with an optional quiet count. Selected is green with an ivory label.
- **Phones:** the row scrolls sideways with edge fades.
- **Desktop:** the row wraps.

### 6. Tabs
- **Look:** pill tabs on paper, soft with the selected one green, 44px tall, with an optional quiet count. On the band, the tokens swap.
- **Behaviour:** a real tablist, moved with the arrow keys, Home and End. The tabs scroll sideways on phones.

### 7. Text Field
- **Label:** above the field, in helper 600.
- **Input:** a 48px pill with a raised fill and a 1px field-border stroke. A textarea takes the surface radius.
- **Helper line:** one line below, with an optional counter on its right.
- **Error:** a danger line with an icon replaces the helper, the stroke turns danger, and on submit focus moves to the first error.

### 8. Menu
- **Trigger:** the ⋯ icon button, named "Options for {thing}".
- **Desktop:** a 220px popover on sheet, with the lift shadow, revealed at quick.
- **Phones:** a sheet of list rows.
- **Order:** a destructive item goes last, in danger, after a divider.
- **Closing:** Esc or a tap outside closes it, and focus returns to the trigger.

### 9. Sheet
- **Phones:** a bottom sheet at full width, with a grabber and 16px top corners, rising at move.
- **Desktop:** centred, 480px wide for forms or 640px for lists.
- **Title:** Caslon section.
- **Action bar:** one pinned bar. The primary is full width, with Cancel as a text button beside it on desktop and below it on phones. Cancel and Esc close the sheet.

### 10. Avatar and Avatar Stack
- **Avatar:** a round bookcloth disc with an initial or one line icon, at 24, 32, 40 or 72px.
- **Stack:** up to four discs, each overlapping the last by a quarter of its size with a 2px paper ring, then a "+n" disc. It reads as "{n} members".

### 11. Empty State
- **Parts:** a 24px line icon in a soft medallion, a Caslon title, one plain line and at most one action (secondary or text).
- **Placement:** left-aligned inside a section; centred when it is the whole page.
- **Error variant:** the same shape, with "Try again".

### 12. Loading Placeholder
- **Covers:** cloth jackets, never grey.
- **Text:** soft bars at line height that breathe.
- **Status:** one hidden "Loading…" status per region.

The placeholder is the same size as the content, so nothing jumps.

### 13. Switch
- **Look:** a 52×32px pill with a 24px knob. Off is soft with a field-border stroke. On is green, with the knob in on-green. The knob slides at quick.
- **Where:** only in a list row's trailing slot, named by the row's title.
- **Behaviour:** it changes the setting at once (no Save), and shows an error line under the row if the change fails.

### Profile pieces (13 Dec 2026)
Three pieces on top of the 13 blocks, approved by Michael with the Profile page. Each is in `/admin/blocks` (section 14) in light and dark.
- **Avatar ring** (an Avatar variant): a 3px conic ring of the six bookcloth tokens (`--bv-cloth-*`) with a 3px paper gap, around the profile avatar (80px on phones, 150px on desktop). With something being read it is a button named "Reading now"; with nothing to show there is no ring and no button, and the space stays.
- **ListBubble:** a 66px circle on phones (84px on desktop) in a sheet fill with a line ring, holding the list's first three covers, tiny and fanned (cloth first, art fading in). The name sits underneath, wrapping to two lines, never "…". The owner sees a small lock badge on private lists; the owner's last circle is a + named "New".
- **Bookcase:** rows of face-out covers (the Cover block), three to a shelf on phones and four from 900px, each row standing on a 3px ink shelf with a soft ledge shadow (`--bv-ledge`). A pinned cover carries a small round pin badge, top right. Each tile links to its book, named by the title. Pages of 30 load as the last shelf scrolls into view. Loading shows six cloth jackets on two shelves at full size.

New tokens for these pieces (`tokens.css`, phone value then desktop): `--bv-cloth-green`, `--bv-cloth-rust`, `--bv-cloth-ink-blue`, `--bv-cloth-mustard`, `--bv-cloth-plum`, `--bv-cloth-sage` (the six bookcloths, as listed under Colors); `--bv-ring-gap` 3px; `--bv-shelf` 3px; `--bv-avatar-profile` 80px / 150px; `--bv-bubble` 66px / 84px; `--bv-bubble-mini` 21px / 27px; `--bv-bubble-col` 70px / 88px; `--bv-pin` 22px; and `--bv-ledge` (the shelf shadow, in the theme blocks).

### Navigation
- **Desktop header:** the Caslon wordmark; Home, Discover, My Books and Clubs in 600 with the active one in ink (on-band on the band); the search field as a soft pill; then the avatar.
- **Phones:** the slim logo bar, then the fixed bottom nav.
- **Links:** Michael approved four kinds, and none of them is underlined at rest:
  - pill navigation
  - chevron rows
  - text buttons
  - links inside sentences, which underline on hover only

### Year Spine Shelf (signature)
Twelve month columns on a 3px ink baseline, with each finished book as a bookcloth spine. It sits on a sheet, never on the band.

### Wording in blocks
No new reader strings without Michael's approval. No exclamation marks, and no "Oops".
- **Empty state:** say what this place is and how it fills, in one line, with one action named by a verb ("Discover books").
- **Load error:** say what failed, add "Nothing has been saved.", then "Try again".
- **Field error:** name the fix ("Add a name.", "Pick a date after today."), never "Invalid".
- **Confirm sheet:** the primary names the action ("Delete list"), never "OK" or "Yes". The secondary is "Cancel".

## Testing the design

Tests check what a reader sees and does, so a redesign changes tests only where the reader's experience changed.

- **Find things the way a reader does.** Use role and accessible name (`getByRole("button", { name: "Options for Middlemarch" })`), a region by its heading, or a label. Use a block's class (`bvb-*`) only to check a block's own look. Never select by a page's private class (`bv-*`, `bvr-*`): those go when a page is rebuilt.
- **Write for both layouts.** A Menu is a popover on a desktop and a Sheet of rows on a phone. Reach its items with `getByRole("menuitem").or(getByRole("dialog").getByRole("button"))`.
- **Match only what is visible.** A cover blank keeps an `aria-hidden` copy of the title, so a text match takes `.filter({ visible: true })`.
- **Wait for the page.** Before reading a menu, wait for its trigger (`waitFor`). Never branch on `count()` straight after `goto`.
- **Tap the chip, not its hidden input.** A ChipChoiceGroup's radio is visually hidden, so click its `label.bvb-chip`.
- **A rebuild is ready only on the full suite.** A rebuild pull request passes every frontend shard, not only its own page's specs. A test that expects the old page is updated in the same pull request. Where the old behaviour was broken, the page is fixed instead (fix or replace).
- **Removed features take their tests with them.** Delete the test with a one-line note of what was dropped and who approved it. Don't leave it skipped.
- **Screenshots.** Visual specs cover each block, shape and rebuilt page, at 390 and 1440, light and dark. Baselines change only with Michael's `update-baselines` label.

## Do's and Don'ts

### Do:
- **Do** build every page from the 13 blocks in one of the 5 shapes.
- **Do** take every spacing, radius, size, colour and timing from a `--bv-*` token.
- **Do** keep one primary action per screen and put the rest behind the ⋯ menu or a tab.
- **Do** paint the cloth jacket first and reveal the artwork over it.
- **Do** keep the cloth band to the three reading tabs (Home, Discover, My Books), and put every cover on paper or a sheet.
- **Do** give every control a 44px hit area and the rust focus ring.
- **Do** use Caslon at 17px or larger, and Source Sans for everything else.

### Don't:
- **Don't** add a new block, page shape, token or reader-facing option without Michael's approval.
- **Don't** restyle a block on a page, or write a literal px, rem, colour or duration.
- **Don't** underline links at rest.
- **Don't** put two trailing elements in a row, or more than one action on a card.
- **Don't** use grey placeholders; loading is cloth.
- **Don't** put the cloth band on book pages, the reading page, clubs or Settings.
- **Don't** add eyebrow labels, streaks, confetti or bounce.
- **Don't** add the `update-baselines` label unless you are Michael.
- **Don't** select a page's private `bv-*` class in a test, or call a rebuild ready before the full frontend suite passes.
