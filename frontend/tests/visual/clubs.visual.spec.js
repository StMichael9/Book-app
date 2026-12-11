import { mkdirSync } from "node:fs";
import { expect, test, withMoreClubs } from "../support/clubsFixture.js";
import { VARIANTS } from "./support.js";

// The club page (/clubs/5) in its full state and its empty state (no meeting, no vote), and the clubs list (/clubs), at 390 and 1440, light and dark,
// on the shared mocked clubs API with a fixed clock, a fixed time zone and fixed data. Baselines are made only in CI on Linux (see support.js).
test.use({ timezoneId: "UTC", locale: "en-GB" });
const person = (name, role = null) => ({ name, initials: name[0], patron: false, role });
const reply = (id, name, body, at) => ({ id, body, author: person(name), mine: false, anchor: null, created_at: at, edited_at: null });
const PINNED = { id: 40, body: "We’re meeting on video this Thursday instead of at Amara’s. The link is in the meeting.", author: person("Kamara", "owner"), mine: false, anchor: null, created_at: "2026-12-05T10:00:00Z", edited_at: null,
  reply_count: 2, replies: [reply(51, "Amara", "Thanks, that works better for me.", "2026-12-06T08:00:00Z"), reply(52, "Joel", "Will it be recorded?", "2026-12-06T09:00:00Z")] };
const post = (id, name, body, page, at, extra = {}) => ({ id, body, author: person(name), mine: false, anchor: { unit: "pages", value: page }, created_at: at, edited_at: null, reply_count: 0, replies: [], ...extra });
const suggestion = (id, title, author, votes, mine = false) => ({ id, book: { id, title, authors: [author], cover_image_url: null, page_count: 300 }, suggested_by: { name: "Ana" }, note: null, votes, my_vote: mine, mine: false });
// The full club: a meeting with the reader's RSVP, an open vote (with its close date), an announcement with replies, posts in two parts with replies, "n new" on Discussion and
// locked parts further on.
export function fillClub(app) {
  app.count = 8; app.sharing = 3; app.summary = undefined; app.plus = false; app.limit = undefined;
  app.meeting = { id: 21, starts_at: "2026-12-10T19:00:00Z", place: null, link: "https://example.com/call", questions: ["What does the House want from him?"], counts: { going: 4, maybe: 1, no: 0 }, my_rsvp: "going" };
  app.rsvps = ["going", "going", "maybe", "going", "going", null, null, null];
  app.suggestions = [suggestion(61, "Never Let Me Go", "Kazuo Ishiguro", 4, true), suggestion(62, "Circe", "Madeline Miller", 2), suggestion(63, "The Bee Sting", "Paul Murray", 1)];
  app.voteCloses = "2026-12-19T12:00:00Z";
  app.newPosts = 2; app.pinned = PINNED;
  const thread = [reply(71, "Priya", "I don’t trust him at all. Every answer is a test.", "2026-12-05T12:00:00Z"), reply(72, "Sam", "I think the House is the only honest one in the book.", "2026-12-05T20:00:00Z"), reply(73, "Tom", "Same question here. Can’t wait to talk it through.", "2026-12-06T08:00:00Z")];
  app.posts = [post(33, "Ana", "Dorothea’s choice in chapter 20 finally makes sense to me.", 205, "2026-12-06T10:00:00Z", { reply_count: 3, replies: thread }),
    post(34, "Sam", "The statues! I keep picturing the minotaur in the rain.", 150, "2026-12-06T07:00:00Z", { reply_count: 1, replies: [reply(74, "Ana", "Yes! That image stays with you.", "2026-12-06T09:00:00Z")] }),
    post(35, "Rae", "Loving how calm it is, even when nothing makes sense yet.", 120, "2026-12-05T10:00:00Z", { mine: true }),
    post(36, "Priya", "The first page is so strange. I had to read it twice.", 40, "2026-12-01T10:00:00Z"),
    { id: 32, locked: true, unlocks_at: { unit: "pages", value: 450 }, author: { name: "Tom" }, created_at: "2026-12-06T11:00:00Z" },
    { id: 31, locked: true, unlocks_at: { unit: "pages", value: 310 }, author: { name: "Sam" }, created_at: "2026-12-06T10:00:00Z" }];
}
// A club of 300: 214 share their page, so the fore-edge shows a density strip instead of faces, and the members tab shows the five nearest.
export function fillBigClub(app) {
  fillClub(app);
  app.count = 300; app.sharing = 214; app.limit = null; app.plus = true;
  app.meeting.counts = { going: 84, maybe: 12, no: 0 };
  app.summary = { sharing: 214, bins: Array.from({ length: 48 }, (_, index) => Math.round(2 + 14 * Math.exp(-(((index - 21) / 9) ** 2)) + (index % 5))) };
}
const PAGES = [["club", "/clubs/5", "Tuesday Readers", fillClub], ["club-big", "/clubs/5", "Tuesday Readers", fillBigClub], ["club-empty", "/clubs/5", "Tuesday Readers", null], ["clubs-list", "/clubs", "Your clubs", app => withMoreClubs(app, 2)], ["clubs-one", "/clubs", "Tuesday Readers", null]];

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

// The write sheet and an open thread, in the same four variants as the pages.
for (const [theme, width, height] of VARIANTS) {
  test(`club write sheet at ${width} (${theme})`, async ({ page, app }) => {
    fillClub(app);
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await open(page, "/clubs/5", "Tuesday Readers", theme, width, height);
    await page.getByRole("button", { name: "Write a post" }).click();
    const sheet = page.getByRole("dialog", { name: "Write a post" });
    await expect(sheet).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`club-write-sheet-${width}-${theme}.png`);
  });
  test(`club open thread at ${width} (${theme})`, async ({ page, app }) => {
    fillClub(app);
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await open(page, "/clubs/5", "Tuesday Readers", theme, width, height);
    await page.getByRole("button", { name: "3 replies" }).click();
    await expect(page.getByText("Same question here. Can’t wait to talk it through.")).toBeVisible();
    await page.mouse.move(0, 0); await page.waitForTimeout(500); // the pointer and the button's tap fade have settled
    await expect(page.locator("main")).toHaveScreenshot(`club-thread-${width}-${theme}.png`);
  });
}

// Set CLUB_SHOTS=<folder> (and VISUAL_ALLOW_LOCAL=1) to write every state of the club screens as PNGs for the audit. They are never committed.
test("club review shots", async ({ page, app }) => {
  test.skip(!process.env.CLUB_SHOTS, "Set CLUB_SHOTS=<folder> to write the review screenshots.");
  mkdirSync(process.env.CLUB_SHOTS, { recursive: true });
  const settle = () => page.waitForTimeout(600); // the fore-edge fill moves for 300ms when the page changes
  const shoot = async (name, theme, width, height, path = "/clubs/5", heading = "Tuesday Readers") => { await open(page, path, heading, theme, width, height); return `${process.env.CLUB_SHOTS}/${name}-${width}-${theme}.png`; };
  for (const [theme, width, height] of [["dark", 390, 844], ["light", 1440, 1000]]) {
    fillClub(app);
    await settle(); await page.screenshot({ path: await shoot("club", theme, width, height), fullPage: true });
    for (const tab of ["books", "members"]) { await page.getByRole("tab", { name: new RegExp(`^${tab}`, "i") }).click(); await settle(); await page.screenshot({ path: `${process.env.CLUB_SHOTS}/club-${tab}-${width}-${theme}.png`, fullPage: true }); }
    await page.getByRole("tab", { name: /^Discussion/ }).click();
    await page.getByRole("button", { name: "3 replies" }).click();
    await settle(); await page.screenshot({ path: `${process.env.CLUB_SHOTS}/club-thread-${width}-${theme}.png`, fullPage: true });
    await page.getByRole("button", { name: "Write a post" }).click();
    await settle(); await page.screenshot({ path: `${process.env.CLUB_SHOTS}/club-write-sheet-${width}-${theme}.png` });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Update my page" }).click();
    await settle(); await page.screenshot({ path: `${process.env.CLUB_SHOTS}/club-update-page-${width}-${theme}.png` });
    await page.getByLabel("Page or %").fill("880");
    await page.getByRole("button", { name: "Save page", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Finished the book?" })).toBeVisible();
    await settle(); await page.screenshot({ path: `${process.env.CLUB_SHOTS}/club-finished-step-${width}-${theme}.png` });
    await page.keyboard.press("Escape");
    if (!(await page.getByRole("button", { name: "Reply to Ana" }).count())) await page.getByRole("button", { name: "3 replies" }).click(); // a saved page refreshes the club and closes threads
    await page.getByRole("button", { name: "Reply to Ana" }).click();
    await settle(); await page.screenshot({ path: `${process.env.CLUB_SHOTS}/club-reply-sheet-${width}-${theme}.png` });
    await page.keyboard.press("Escape");
    fillBigClub(app);
    await settle(); await page.screenshot({ path: await shoot("club-big", theme, width, height), fullPage: true });
    fillClub(app); app.meeting = undefined; app.suggestions = undefined; app.pinned = undefined; app.posts = [];
    await settle(); await page.screenshot({ path: await shoot("club-empty", theme, width, height), fullPage: true });
    await settle(); await page.screenshot({ path: await shoot("clubs-list", theme, width, height, "/clubs", "Your clubs"), fullPage: true });
  }
});

// Join a club on a phone: the camera first (a fixed dark frame stands in for it), then "or type the invite code".
for (const [theme, width, height] of VARIANTS.filter(variant => variant[1] === 390)) {
  test(`join a club sheet at ${width} (${theme})`, async ({ page, app }) => {
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("denied", "NotAllowedError"); }; });
    withMoreClubs(app);
    await open(page, "/clubs", "Your clubs", theme, width, height);
    await page.getByRole("button", { name: "Join a club" }).click();
    const sheet = page.getByRole("dialog", { name: "Join a club" });
    await expect(sheet.getByLabel("Invite code")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(sheet).toHaveScreenshot(`join-club-${width}-${theme}.png`);
  });
}

// Batch C1: the invite sheet, the plan sheet, the "Your clubs" sheet and the Books tab.
const sheetShots = [
  ["invite-sheet", "/clubs/5", async page => { await page.getByRole("button", { name: "Options for Tuesday Readers" }).click(); await page.getByRole("menuitem", { name: "Invite people" }).or(page.getByRole("dialog").getByRole("button", { name: "Invite people" })).click(); await expect(page.locator(".bvb-qr svg")).toBeVisible({ timeout: 20000 }); return page.getByRole("dialog", { name: "Invite people" }); }],
  ["plan-sheet", "/clubs/5?tab=books", async page => { await page.getByRole("button", { name: "Options for Middlemarch" }).click(); await page.getByRole("menuitem", { name: "Edit reading plan" }).or(page.getByRole("dialog").getByRole("button", { name: "Edit reading plan" })).click(); return page.getByRole("dialog", { name: "Reading plan" }); }],
  ["your-clubs-sheet", "/clubs", async page => { await page.getByRole("button", { name: "Your clubs" }).click(); return page.getByRole("dialog", { name: "Your clubs" }); }],
];
for (const [name, path, open] of sheetShots) for (const [theme, width, height] of VARIANTS) {
  test(`${name} at ${width} (${theme})`, async ({ page, app }) => {
    fillClub(app);
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await page.clock.setFixedTime(new Date("2026-12-07T09:00:00Z"));
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
    await page.setViewportSize({ width, height });
    await page.goto(path);
    const sheet = await open(page);
    await expect(sheet).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(sheet).toHaveScreenshot(`${name}-${width}-${theme}.png`);
  });
}
for (const [theme, width, height] of VARIANTS) {
  test(`club books tab at ${width} (${theme})`, async ({ page, app }) => {
    fillClub(app);
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await open(page, "/clubs/5?tab=books", "Tuesday Readers", theme, width, height);
    await expect(page.getByRole("region", { name: "Books" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Books" })).toHaveScreenshot(`club-books-${width}-${theme}.png`);
  });
}
