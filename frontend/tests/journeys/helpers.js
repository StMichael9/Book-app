// Shared steps and checks for the reader journeys. They run against a real local stack (see playwright.config.js in this folder),
// never against production, and never mock the API.
import { expect, test } from "@playwright/test";

export const PASSWORD = "journey-test-password-1";

// A fresh address for every account, so the four projects (390/1440 x light/dark) can share one throwaway database.
export function freshEmail(label) {
  return `journeys-${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}@example.com`;
}

// The profile sheet ("Let friends find you?") opens on a new account's first ordinary page. The journeys answer it the way a
// cautious reader would, wherever it appears, and record that it interrupted them.
export async function answerProfilePrompt(page, testInfo) {
  await page.addLocatorHandler(page.getByRole("dialog", { name: "Let friends find you?" }), async dialog => {
    testInfo.annotations.push({ type: "interruption", description: `Profile prompt opened on ${new URL(page.url()).pathname}` });
    await dialog.getByRole("button", { name: "Keep my profile private" }).click();
  });
}

// Expected noise that is not a finding: the silent session refresh of a signed-out visitor, a deliberate wrong-password check,
// and catalogue lookups that leave the sandbox (the local stack has no outside network).
const EXPECTED = [/\/auth\/refresh$/, /openlibrary\.org/, /googleapis\.com/, /bookshop\.org/];

// Listens for console errors, page errors, failed requests and 4xx/5xx answers for the whole test, and stores them as
// annotations (they are findings to read, not failures of the journey itself).
export function watch(page, testInfo, { allow = [] } = {}) {
  const ignore = url => [...EXPECTED, ...allow].some(pattern => pattern.test(url));
  const note = (type, description) => testInfo.annotations.push({ type, description: `${description} (on ${safePath(page)})` });
  page.on("console", message => {
    if (message.type() !== "error") return;
    const location = message.location()?.url || "";
    if (/Failed to load resource/.test(message.text()) && ignore(location)) return;
    note("console-error", message.text().slice(0, 300));
  });
  page.on("pageerror", error => note("page-error", error.message.slice(0, 300)));
  page.on("requestfailed", request => { if (!ignore(request.url())) note("request-failed", `${request.method()} ${request.url()} ${request.failure()?.errorText}`); });
  page.on("response", response => {
    if (response.status() >= 400 && !ignore(response.url())) note("http-error", `${response.status()} ${response.request().method()} ${response.url()}`);
  });
}

function safePath(page) {
  try { return new URL(page.url()).pathname; } catch { return page.url(); }
}

// Layout checks a reader would notice: sideways scrolling, an empty main area, text cut off by its own box. Stored as annotations.
export async function checkLayout(page, testInfo, label) {
  const report = await page.evaluate(() => {
    const doc = document.documentElement;
    const main = document.querySelector("main");
    const clipped = [...document.querySelectorAll("main button, main a, main h1, main h2, main h3")]
      .filter(el => el.offsetParent && el.clientWidth > 2 && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflow === "hidden" && getComputedStyle(el).textOverflow !== "ellipsis")
      .slice(0, 5).map(el => (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 60));
    const wide = [...document.querySelectorAll("main *")]
      .filter(el => { const box = el.getBoundingClientRect(); return box.width > 0 && box.right > doc.clientWidth + 1 && getComputedStyle(el).position !== "fixed"; })
      .filter(el => !el.closest("[data-scroll-row], .bv-rail, .bv-chip-row, [role=tablist], [role=list][aria-orientation=horizontal]"))
      .slice(0, 3).map(el => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`.slice(0, 80));
    return { sideways: doc.scrollWidth > doc.clientWidth + 1, scrollWidth: doc.scrollWidth, width: doc.clientWidth,
      blank: !main || main.innerText.trim().length < 20, clipped, wide };
  });
  const where = `${label} at ${testInfo.project.name}`;
  if (report.sideways) testInfo.annotations.push({ type: "overflow", description: `${where}: page scrolls sideways (${report.scrollWidth}px in ${report.width}px) ${report.wide.join(", ")}` });
  if (report.blank) testInfo.annotations.push({ type: "blank", description: `${where}: main area is empty` });
  if (report.clipped.length) testInfo.annotations.push({ type: "clipped", description: `${where}: clipped text: ${report.clipped.join(" | ")}` });
  return report;
}

// Opens a page and records how long it took to show its main heading.
export async function open(page, testInfo, path, heading) {
  const started = Date.now();
  await page.goto(path);
  if (heading) await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible({ timeout: 15_000 });
  else await page.waitForLoadState("networkidle");
  const ms = Date.now() - started;
  if (ms > 2500) testInfo.annotations.push({ type: "slow", description: `${path} took ${ms} ms to show its heading at ${testInfo.project.name}` });
  return ms;
}

export async function shot(page, testInfo, name) {
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
}

// Header search on wide screens; on phones the header has no search box, so the reader goes through Discover.
export async function searchFor(page, query) {
  const box = page.getByRole("combobox", { name: "Search books" });
  if (await box.isVisible()) {
    await box.fill(query);
    await box.press("Enter");
  } else {
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Discover" }).click();
    const field = page.getByRole("combobox", { name: "Search book titles" });
    await field.fill(query);
    await field.press("Enter");
  }
  await expect(page).toHaveURL(/\/browse\?.*(q|book)=/);
}

export async function nav(page, name) {
  const wide = page.getByRole("navigation", { name: "Main navigation" });
  const phone = page.getByRole("navigation", { name: "Mobile navigation" });
  const bar = (await wide.isVisible()) ? wide : phone;
  await bar.getByRole("link", { name, exact: true }).click();
}

export async function signUp(page, testInfo, label, { from = "/register" } = {}) {
  const email = freshEmail(label);
  if (from) await page.goto(from);
  await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).not.toHaveURL(/\/register/, { timeout: 15_000 });
  return email;
}

// The quickest way through onboarding for journeys that are not about onboarding.
export async function skipWelcome(page) {
  await expect(page).toHaveURL(/\/welcome/);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page).not.toHaveURL(/\/welcome/);
}

// Saves a catalogue book and starts reading it from its book page; returns the reading page URL.
export async function startReading(page, title) {
  await page.getByRole("link", { name: "Open or start your reading" }).click();
  await expect(page).toHaveURL(/\/my-books\/\d+$/);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  return page.url();
}

export async function logPage(page, value) {
  await page.getByLabel("Page or %").fill(String(value));
  await page.getByRole("button", { name: "Save page" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Saved page ${value}` })).toBeVisible();
}

export { test, expect };
