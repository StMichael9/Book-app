import { mkdirSync } from "node:fs";
import { expect, test } from "../support/clubsFixture.js";
import { VARIANTS } from "./support.js";

// The club page (/clubs/5) in its full state and its empty state (no meeting, no vote), and the clubs list (/clubs), at 390 and 1440, light and dark,
// on the shared mocked clubs API with a fixed clock, a fixed time zone and fixed data. Baselines are made only in CI on Linux (see support.js).
test.use({ timezoneId: "UTC", locale: "en-GB" });
const PINNED = { id: 40, body: "Questions for Thursday: what does the House want from him, and do we trust the Other?", author: { name: "Kamara", initials: "K", patron: false }, mine: false, anchor: null, created_at: "2026-12-05T10:00:00Z", edited_at: null };
const suggestion = (id, title, author, votes, mine = false) => ({ id, book: { id, title, authors: [author], cover_image_url: null, page_count: 300 }, suggested_by: { name: "Ana" }, note: null, votes, my_vote: mine, mine: false });
// The full club: a meeting with the reader's RSVP, an open vote (with its close date), a pinned post, "n new" on Discussion and locked posts further on.
export function fillClub(app) {
  app.meeting = { id: 21, starts_at: "2026-12-10T19:00:00Z", place: null, link: "https://example.com/call", questions: ["What does the House want from him?"], counts: { going: 4, maybe: 1, no: 0 }, my_rsvp: "going" };
  app.rsvps = ["going", "going", "maybe", "going", "going", null, null, null];
  app.suggestions = [suggestion(61, "Never Let Me Go", "Kazuo Ishiguro", 4, true), suggestion(62, "Circe", "Madeline Miller", 2), suggestion(63, "The Bee Sting", "Paul Murray", 1)];
  app.voteCloses = "2026-12-19T12:00:00Z";
  app.newPosts = 2; app.pinned = PINNED; app.posts = [PINNED, ...app.posts];
}
const PAGES = [["club", "/clubs/5", "Tuesday Readers", fillClub], ["club-empty", "/clubs/5", "Tuesday Readers", null], ["clubs-list", "/clubs", "Your clubs", null]];

async function open(page, path, heading, theme, width, height) {
  await page.clock.setFixedTime(new Date("2026-12-07T09:00:00Z"));
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
  await page.setViewportSize({ width, height });
  await page.goto(path);
  await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
  await page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".bv-cover img").evaluateAll(images => Promise.all(images.map(image => image.decode().catch(() => {}))));
}

for (const [name, path, heading, fill] of PAGES) for (const [theme, width, height] of VARIANTS) {
  test(`${name} at ${width} (${theme})`, async ({ page, app }) => {
    if (fill) fill(app);
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await open(page, path, heading, theme, width, height);
    await expect(page.locator("main")).toHaveScreenshot(`${name}-${width}-${theme}.png`);
  });
}

test("club review shots", async ({ page, app }) => {
  fillClub(app);
  test.skip(!process.env.CLUB_SHOTS, "Set CLUB_SHOTS=<folder> to write the two review screenshots.");
  mkdirSync(process.env.CLUB_SHOTS, { recursive: true });
  for (const [theme, width, height] of [["dark", 390, 844], ["light", 1440, 1000]]) {
    await open(page, "/clubs/5", "Tuesday Readers", theme, width, height);
    await page.screenshot({ path: `${process.env.CLUB_SHOTS}/clubs-${width}-${theme}.png`, fullPage: true });
  }
});
