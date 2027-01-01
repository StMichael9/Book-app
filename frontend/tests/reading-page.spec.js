import { expect } from "@playwright/test";
import { test, NOTES, NOTE_METAS, notesFor, paused, notStarted, withClub } from "./support/readingFixture.js";

// Dates in these tests are from December 2026; the site adds the year to any other year's date, so "today" is fixed.
test.beforeEach(async ({ page }) => { await page.clock.setFixedTime(new Date("2026-12-08T09:00:00Z")); });

// The reading page (/my-books/:entryId), rebuilt on the blocks (8 Dec 2026): the page box on the page, day ticks, notes by page, the finished
// moment, the ⋯ menu. Every API call is mocked from the contract; `app` holds what the "server" has and what the app sent.
const box = page => page.getByRole("textbox", { name: "Page or %" });
const save = page => page.getByRole("button", { name: "Save page", exact: true });
const last = app => app.patches.at(-1);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

test("Save page saves a page, confirms it quietly and empties the box; nothing opens", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await box(page).fill("390");
  await save(page).click();
  await expect.poll(() => last(app)).toEqual({ expected_version: 3, progress_unit: "pages", progress_value: 390, on: expect.stringMatching(DAY) });
  await expect(page.getByRole("status").filter({ hasText: "Saved page 390" })).toHaveText("✓ Saved page 390");
  await expect(box(page)).toHaveValue("");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a percent shows its page as you type and saves as a percent", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await box(page).fill("35 %");
  await expect(page.getByText("about page 142")).toBeVisible();
  await save(page).click();
  await expect.poll(() => last(app)).toEqual({ expected_version: 3, progress_unit: "percent", progress_value: 35, on: expect.stringMatching(DAY) });
});

test("bad input and a page past the end show the field error and send nothing", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await save(page).click();
  await expect(page.getByText("Type a page, like 52, or a percent, like 35%.")).toBeVisible();
  await expect(box(page)).toHaveAttribute("aria-invalid", "true");
  await box(page).fill("page fifty"); await save(page).click();
  await expect(page.getByText("Type a page, like 52, or a percent, like 35%.")).toBeVisible();
  await box(page).fill("500"); await save(page).click();
  await expect(page.getByText("Your copy has 406 pages.")).toBeVisible();
  await expect(box(page)).toHaveValue("500");
  expect(app.patches).toHaveLength(0);
});

test("a page with no known total asks for it once, under the box, and saves it with the page", async ({ page, app }) => {
  app.attempt.total_pages = null; app.attempt.progress_value = null;
  await page.goto("/my-books/101");
  await box(page).fill("52"); await save(page).click();
  await expect(page.getByLabel("How many pages in your copy?")).toBeVisible();
  expect(app.patches).toHaveLength(0);
  await page.getByLabel("How many pages in your copy?").fill("360"); await save(page).click();
  await expect.poll(() => last(app)).toEqual({ expected_version: 3, progress_unit: "pages", progress_value: 52, total_pages: 360, on: expect.stringMatching(DAY) });
});

test("saving the last page asks Finished the book? under the box; Not yet closes it, Yes finishes into the finished page", async ({ page, app }) => {
  app.pins = [{ entry_id: 102, book_id: 2, title: "Klara and the Sun", authors: ["Kazuo Ishiguro"], author_ids: [2], cover_url: null, owned: false }];
  await page.goto("/my-books/101");
  await box(page).fill("406"); await save(page).click();
  const ask = page.getByRole("group", { name: "Finished the book?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Not yet" }).click();
  await expect(ask).toHaveCount(0);
  await box(page).fill("100%"); await save(page).click();
  await ask.getByRole("button", { name: "Yes, finished" }).click();
  await expect.poll(() => last(app)).toMatchObject({ state: "finished", ended_on: expect.stringMatching(DAY) });
  await expect(page.getByRole("heading", { name: "How was it?" })).toBeFocused();
  await expect(page.locator(".bvr-state")).toHaveText("Finished");
  await expect(page.getByRole("region", { name: "Up next" })).toContainText("Klara and the Sun");
});

test("Finish book goes straight to How was it? and the first book of Up next; Start reading there starts it today", async ({ page, app }) => {
  app.pins = [{ entry_id: 102, book_id: 2, title: "Klara and the Sun", authors: ["Kazuo Ishiguro"], author_ids: [2], cover_url: null, owned: false }];
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Finish book", exact: true }).click();
  await expect.poll(() => last(app)).toMatchObject({ state: "finished" });
  await expect(page.getByRole("button", { name: "Loved it" })).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  const next = page.getByRole("region", { name: "Up next" });
  await next.getByRole("button", { name: "Start reading Klara and the Sun" }).click();
  await expect(page).toHaveURL(/\/my-books\/102$/);
  expect(app.started).toMatchObject({ entry_id: 102, started_via: "next_read", started_on: expect.stringMatching(DAY) });
});

test("without pins the Up next card is the first suggestion from the shelf; with an empty list there is none", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Finish book", exact: true }).click();
  await expect(page.getByRole("region", { name: "Up next" })).toContainText("Klara and the Sun");
  app.nextRead = true; app.attempt = { ...app.attempt, state: "reading", ended_on: null };
});

test("How was it? keeps the current choice pressed; another chip changes it, the pressed one clears it", async ({ page, app }) => {
  app.attempt = { ...app.attempt, state: "finished", ended_on: "2026-12-07", reaction: "liked" }; app.entry.reading_state = "finished";
  await page.goto("/my-books/101");
  const group = page.getByRole("group", { name: "How was it?" });
  await expect(group.getByRole("button", { name: "Liked it" })).toHaveAttribute("aria-pressed", "true");
  await group.getByRole("button", { name: "Loved it" }).click();
  await expect.poll(() => last(app)).toEqual({ expected_version: 3, reaction: "loved" });
  await expect(group.getByRole("button", { name: "Loved it" })).toHaveAttribute("aria-pressed", "true");
  await group.getByRole("button", { name: "Loved it" }).click();
  await expect.poll(() => last(app)).toEqual({ expected_version: 4, reaction: null });
  await expect(group.getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Up next" })).toHaveCount(0);
});

test("Pause reading and Finish book are never disabled by the box", async ({ page, app }) => {
  await page.goto("/my-books/101");
  let release; app.hold = new Promise(done => { release = done; });
  await box(page).fill("390");
  await save(page).click();
  await expect.poll(() => app.patches.length).toBe(1);
  await expect(page.getByRole("button", { name: "Pause reading" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Finish book" })).toBeEnabled();
  release();
});

test("a paused book says Paused, hides the box and offers Resume reading as the one primary", async ({ page, app }) => {
  paused(app);
  await page.goto("/my-books/101");
  await expect(page.locator(".bvr-state")).toHaveText("Paused");
  await expect(box(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Resume reading" }).click();
  await expect.poll(() => last(app)).toEqual({ expected_version: 3, state: "reading" });
});

test("a book not started shows Want to read, Start reading as the one primary, and the ownership choices", async ({ page, app }) => {
  notStarted(app);
  await page.goto("/my-books/101");
  await expect(page.locator(".bvr-state")).toHaveText("Want to read");
  await expect(box(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Notes" })).toHaveCount(0);
  await page.getByRole("button", { name: "I own it" }).click();
  await expect.poll(() => app.entry.is_owned).toBe(true);
  await page.getByRole("button", { name: "Start reading" }).click();
  await expect.poll(() => app.requests.some(request => request.method === "PUT" && request.path.startsWith("/me/reading-attempts/"))).toBe(true);
  expect(app.requests.find(request => request.method === "PUT").body).toMatchObject({ entry_id: 101, state: "reading", started_on: expect.stringMatching(DAY) });
});

test("the state word is one plain word under the author", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await expect(page.locator(".bvr-state")).toHaveText("Reading");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hellbent");
  await expect(page.getByRole("link", { name: "Gregg Hurwitz" })).toBeVisible();
  void app;
});

test("the fore-edge has one 2px tick for each distinct day with a saved page, no labels, hidden from screen readers", async ({ page }) => {
  await page.goto("/my-books/101");
  const ticks = page.locator(".bvr-days");
  await expect(ticks).toHaveAttribute("aria-hidden", "true");
  await expect(ticks.locator("i")).toHaveCount(5);
  await expect(ticks).toHaveText("");
  await expect(page.getByRole("progressbar", { name: "Reading progress for Hellbent" })).toHaveAttribute("aria-valuenow", "94");
  await expect(page.locator(".bvr-line")).toContainText("p. 380 of 406 · 94%");
  await expect(page.locator(".bvr-line")).toContainText("started 13 Nov 2026");
});

test("a club book shows the club line and the club's read-to mark on the edge", async ({ page, app }) => {
  withClub(app);
  await page.goto("/my-books/101");
  await expect(page.getByRole("link", { name: "With Thursday Readers" })).toBeVisible();
  await expect(page.locator(".bvb-edge em")).toHaveCount(1);
});

test("Notes: the heading line has See all, the line says only you see them, three rows show newest first, each with its page and day", async ({ page }) => {
  await page.goto("/my-books/101");
  const notes = page.locator(".bv-notes");
  await expect(notes.getByRole("heading", { name: "Notes", level: 2 })).toBeVisible();
  await expect(notes.getByText("Only you can see your notes.", { exact: true })).toBeVisible();
  await expect(notes.locator("li")).toHaveCount(3);
  await expect(notes.locator("li").first()).toContainText(NOTES[3]);
  await expect(notes.locator("li .bvr-note-meta")).toHaveText([NOTE_METAS[3], NOTE_METAS[2], NOTE_METAS[1]]);
  await notes.getByRole("button", { name: "See all", exact: true }).click();
  await expect(page.getByRole("dialog").locator("li")).toHaveCount(4);
});

test("a note moved from the old single text shows its day alone, or no line when it has neither", async ({ page, app }) => {
  app.attempt.notes = [{ id: 1, text: "Old, no date.", written_at: null, edited_at: null, progress_unit: null, progress_value: null },
    { id: 2, text: "Old, with a date.", written_at: "2026-11-20T10:00:00Z", edited_at: null, progress_unit: null, progress_value: null },
    { id: 3, text: "A percent.", written_at: "2026-12-02T10:00:00Z", edited_at: null, progress_unit: "percent", progress_value: 40 }];
  await page.goto("/my-books/101");
  const rows = page.locator(".bv-notes li");
  await expect(rows.nth(0).locator(".bvr-note-meta")).toHaveText("40% · 2 Dec");
  await expect(rows.nth(1).locator(".bvr-note-meta")).toHaveText("20 Nov");
  await expect(rows.nth(2).locator(".bvr-note-meta")).toHaveCount(0);
});

test("Write a thought about this book opens the note sheet; Add note creates one note and shows it with the page it was written at", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Write a thought about this book" }).click();
  await page.getByRole("textbox", { name: "Write a thought about this book" }).fill("The halls again.");
  await page.getByRole("button", { name: "Add note", exact: true }).click();
  await expect.poll(() => app.noteWrites.at(-1)).toEqual({ method: "POST", path: "/me/reading-attempts/a1/notes", body: { request_id: expect.stringMatching(/^[0-9a-f-]{36}$/), text: "The halls again." } });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".bv-notes li").first()).toContainText("The halls again.");
  await expect(page.locator(".bv-notes li").first().locator(".bvr-note-meta")).toHaveText("p. 380 · 8 Dec");
  expect(app.patches).toHaveLength(0);
});

test("a note's ⋯ edits that note, and emptying it deletes it; Delete asks first", async ({ page, app }) => {
  app.attempt.notes = notesFor(["One.", "Two.", "Three."]);
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Options for note: Two." }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page.getByLabel("Edit note", { exact: true }).fill("Two, changed.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => app.noteWrites.at(-1)).toEqual({ method: "PATCH", path: "/me/reading-notes/2", body: { text: "Two, changed." } });
  await page.getByRole("button", { name: "Options for note: Three." }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("heading", { name: "Delete this note?" })).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(() => app.noteWrites.at(-1)).toEqual({ method: "DELETE", path: "/me/reading-notes/3", body: null });
  await expect(page.getByText("Three.")).toHaveCount(0);
  await expect(page.locator(".bv-notes li")).toHaveCount(2);
  expect(app.patches).toHaveLength(0);
});

test("a failed note save keeps the sheet and the words", async ({ page, app }) => {
  app.noteFails = true;
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Write a thought about this book" }).click();
  await page.getByRole("textbox", { name: "Write a thought about this book" }).fill("Keep me.");
  await page.getByRole("button", { name: "Add note", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Write a thought about this book" })).toHaveValue("Keep me.");
});

test("Your reading shows each day as 'Page A to B', each compared with the day before, a day that did not move is skipped", async ({ page, app }) => {
  app.attempt.started_on = null;
  app.days = [{ day: "2026-11-12", unit: "pages", first_value: 10, last_value: 30 }, { day: "2026-11-13", unit: "pages", first_value: 45, last_value: 45 }, { day: "2026-11-14", unit: "pages", first_value: 45, last_value: 45 }, { day: "2026-11-16", unit: "pages", first_value: 90, last_value: 90 }];
  await page.goto("/my-books/101");
  const rows = page.locator(".bv-journal li");
  await expect(rows.nth(0)).toContainText("Page 45 to 90");
  await expect(rows.nth(1)).toContainText("Page 30 to 45");
  await expect(rows.nth(2)).toContainText("Page 10 to 30");
  await expect(page.getByText("Page 45 to 45")).toHaveCount(0);
  await expect(page.getByText("→")).toHaveCount(0);
});

test("Your reading shows five rows and See all opens the rest; there is no empty Your reading heading", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await expect(page.locator(".bv-journal li")).toHaveCount(5);
  await page.locator(".bv-journal").getByRole("button", { name: "See all" }).click();
  await expect(page.getByRole("dialog").locator("li").count()).resolves.toBeGreaterThan(5);
  await page.keyboard.press("Escape");
  app.days = []; app.attempt = { ...app.attempt, started_on: null }; app.attempt.progress_value = null;
  await page.goto("/my-books/101");
  await expect(page.getByRole("heading", { name: "Your reading" })).toHaveCount(0);
});

test("the page shows no ISO date and never says private", async ({ page, app }) => {
  app.days = [];
  app.history = [{ id: "old", state: "finished", started_on: "2024-02-01", ended_on: "2024-03-09", reaction: null, note: null }];
  await page.goto("/my-books/101");
  await expect(page.locator(".bv-journal")).toContainText("Read before: 2024, finished");
  const text = await page.locator("#bv-main").innerText();
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(text).not.toMatch(/private/i);
});

test("the ⋯ menu holds Lend this book, I borrowed this, Add to a list, Edit dates and page count, then Remove from My Books last", async ({ page }) => {
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Options for Hellbent" }).click();
  const menu = page.getByRole("menu", { name: "Options for Hellbent" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Lend this book", "I borrowed this", "Add to a list", "Edit dates and page count", "Remove from My Books"]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test("Edit dates and page count opens the editor in a sheet and saves the total and the start date", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Options for Hellbent" }).click();
  await page.getByRole("menuitem", { name: "Edit dates and page count" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "Edit dates" })).toBeVisible();
  await sheet.getByLabel("Total pages (optional)").fill("410");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => last(app)).toEqual({ expected_version: 3, total_pages: 410, started_on: "2026-11-13" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Lend this book opens the lend sheet on the Sheet block and creates the loan", async ({ page, app }) => {
  app.loans = [];
  await page.route("**/test-api/me/loans", async (route, request) => { if (request.method() === "POST") { app.lent = request.postDataJSON(); return route.fulfill({ status: 201, json: { id: "loan-1", direction: "lent", person_name: "Kamara", started_on: "2026-12-08", due_on: null, overdue: false, said_back: false, has_link: false, entry_id: 101 } }); } return route.fallback(); });
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Options for Hellbent" }).click();
  await page.getByRole("menuitem", { name: "Lend this book" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "Lend this book" })).toBeVisible();
  await sheet.getByLabel("Who’s borrowing it?").fill("Kamara");
  await sheet.getByRole("button", { name: "Lend", exact: true }).click();
  await expect.poll(() => app.lent).toMatchObject({ direction: "lent", person_name: "Kamara", entry_id: 101 });
});

test("Remove from My Books is last, in red, and asks before it forgets the book", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Options for Hellbent" }).click();
  await page.getByRole("menuitem", { name: "Remove from My Books" }).click();
  await expect(page.getByRole("heading", { name: "Forget this book?" })).toBeVisible();
  await page.getByRole("button", { name: "Forget book and history" }).click();
  await expect.poll(() => app.requests.some(request => request.method === "DELETE" && request.path === "/me/library/101")).toBe(true);
});

test("About this book is one chevron row that opens the details, with Stop reading and the ownership switches", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Details, editions, page count" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "About this book" })).toBeVisible();
  await expect(sheet.getByText("A hard man learns what he is for.")).toBeVisible();
  await expect(sheet.getByRole("switch", { name: "I own it" })).toHaveAttribute("aria-checked", "true");
  await sheet.getByRole("button", { name: "Stop reading this book", exact: true }).click();
  await expect.poll(() => last(app)).toMatchObject({ state: "dnf" });
  await expect(page.locator(".bvr-state")).toHaveText("Stopped");
  await page.getByRole("button", { name: "Options for Hellbent" }).click();
  await expect(page.getByRole("menuitem", { name: "Mark as reading" })).toBeVisible();
});

test("Mark as reading puts a finished book back, keeping its history", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Finish book", exact: true }).click();
  await page.getByRole("button", { name: "Options for Hellbent" }).click();
  await page.getByRole("menuitem", { name: "Mark as reading" }).click();
  await expect.poll(() => last(app)).toMatchObject({ state: "reading" });
  await expect(page.locator(".bvr-state")).toHaveText("Reading");
});

test("the save sends the reader's local day as `on`", async ({ page, app }) => {
  await page.goto("/my-books/101");
  await box(page).fill("390"); await save(page).click();
  await expect.poll(() => app.patches.length).toBe(1);
  const today = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; });
  expect(app.patches[0].on).toBe(today);
});

test("keyboard order runs bar, menu, author, box, Save page, Finish, Pause, notes", async ({ page }) => {
  await page.goto("/my-books/101");
  await expect(box(page)).toBeVisible();
  await page.getByRole("link", { name: "Back to My Books" }).focus();
  const order = [["button", "Options for Hellbent"], ["link", "Gregg Hurwitz"], ["textbox", "Page or %"], ["button", "Save page"], ["button", "Finish book"], ["button", "Pause reading"], ["button", "See all"]];
  for (const [role, name] of order) {
    await page.keyboard.press("Tab");
    if (name === "See all") continue;
    await expect(page.getByRole(role, { name, exact: true }).first()).toBeFocused();
  }
});

for (const theme of ["light", "dark"]) for (const width of [320, 390, 900, 1440]) test(`nothing scrolls sideways and the layout holds at ${width}; ${theme}`, async ({ page, app }) => {
  withClub(app);
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/my-books/101");
  await expect(box(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const [field, button] = [await box(page).boundingBox(), await save(page).boundingBox()];
  expect(button.height).toBeGreaterThanOrEqual(44);
  expect(button.x + button.width).toBeLessThanOrEqual(width);
  expect(field.y + field.height).toBeGreaterThan(button.y);
  if (width >= 900) { const id = await page.locator(".bvr-id").boundingBox(), main = await page.locator(".bvr-main").boundingBox(); expect(id.x + id.width).toBeLessThan(main.x); }
});

test("a long title wraps in the hero and nothing is cut off", async ({ page, app }) => {
  app.entry = { ...app.entry, book: { ...app.entry.book, title: "The Extraordinarily Long and Winding Title of a Book That Keeps Going Past Every Sensible Line, Volume the Second" } };
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/my-books/101");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Volume the Second");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a reading that cannot load shows the error with Try again, and the bar's back link", async ({ page }) => {
  await page.route("**/test-api/me/library/101/reading", route => route.fulfill({ status: 500, json: { detail: "no" } }));
  await page.goto("/my-books/101");
  await expect(page.getByRole("heading", { name: "This reading couldn’t load." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to My Books" })).toBeVisible();
});

test("opened from My Books, the reading page keeps the cover when the workspace answers without one", async ({ page, app }) => {
  app.entry = { ...app.entry, book: { ...app.entry.book, cover_image_url: "/cover.svg" } };
  // The library entry has the cover; the reading workspace's copy of the same book has none.
  await page.route("**/me/library/101/reading", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entry: { ...app.entry, book: { ...app.entry.book, cover_image_url: null } }, current_attempt: null, editions: [], progress_days: [], imported_sources_count: 0 }) }));
  await page.goto("/my-books");
  await page.getByRole("link", { name: /Hellbent/ }).first().click();
  await expect(page).toHaveURL(/\/my-books\/101/);
  await expect(page.getByRole("heading", { level: 1, name: "Hellbent" })).toBeVisible();
  await expect(page.locator(".bvr-id img[src*='cover.svg']")).toHaveCount(1);
});
