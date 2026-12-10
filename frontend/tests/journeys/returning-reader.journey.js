// A reader coming back: Home → reading page → My Books → search → a book page → "Get a copy".
import { answerProfilePrompt, checkLayout, expect, logPage, nav, open, searchFor, shot, signUp, skipWelcome, startReading, test, watch } from "./helpers.js";

test.describe("Returning reader", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    watch(page, testInfo);
    await answerProfilePrompt(page, testInfo);
    // History to come back to: one book being read, at page 120.
    await signUp(page, testInfo, "returning");
    await skipWelcome(page);
    await page.goto("/book/" + (await bookId(page, "Piranesi")));
    await startReading(page, "Piranesi");
    await logPage(page, 120);
  });

  test("picks up where they left off and finds the next book", async ({ page }, testInfo) => {
    await test.step("Home shows the book in progress", async () => {
      await open(page, testInfo, "/home", "Home");
      const now = page.getByRole("region", { name: "Reading now" });
      await expect(now.getByRole("heading", { name: "Piranesi" })).toBeVisible();
      await expect(now.getByText(/p\. 120 of 272/)).toBeVisible();
      await checkLayout(page, testInfo, "home (reading)");
      await shot(page, testInfo, "home");
    });

    await test.step("reading page from Home", async () => {
      await page.getByRole("region", { name: "Reading now" }).getByRole("link", { name: "Piranesi" }).click();
      await expect(page).toHaveURL(/\/my-books\/\d+$/);
      await expect(page.getByText(/p\. 120 of 272/)).toBeVisible();
      await logPage(page, 150);
      await checkLayout(page, testInfo, "reading page");
    });

    await test.step("My Books", async () => {
      await nav(page, "My Books");
      await expect(page.getByRole("heading", { level: 1, name: "My Books" })).toBeVisible();
      await expect(page.getByRole("tab", { name: /Reading 1/ })).toBeVisible();
      await expect(page.getByRole("link", { name: "Piranesi", exact: true })).toBeVisible();
      await checkLayout(page, testInfo, "my books");
      await shot(page, testInfo, "my-books");
    });

    await test.step("search the catalogue", async () => {
      await searchFor(page, "gideon");
      const results = page.getByRole("heading", { name: "Search results" });
      await expect(results).toBeVisible();
      await checkLayout(page, testInfo, "search results");
      await shot(page, testInfo, "search");
      await page.getByRole("heading", { level: 3, name: "Gideon the Ninth" }).getByRole("link").click();
    });

    await test.step("book page and Get a copy", async () => {
      await expect(page).toHaveURL(/\/book\/\d+$/);
      await expect(page.getByRole("heading", { level: 1, name: "Gideon the Ninth" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Get a copy" })).toBeVisible();
      const copy = page.getByRole("link", { name: /Bookshop\.org/ });
      await expect(copy).toHaveAttribute("href", /^https:\/\/bookshop\.org\/search\?keywords=Gideon%20the%20Ninth.*&affiliate=\d+$/);
      await expect(copy).toHaveAttribute("target", "_blank");
      await expect(copy).toHaveAttribute("rel", /sponsored/);
      await expect(page.getByText("We may earn a small commission at no cost to you.")).toBeVisible();
      await checkLayout(page, testInfo, "book page");
      await shot(page, testInfo, "book-page");
    });
  });

  test("a search with no results offers a way on", async ({ page }, testInfo) => {
    await open(page, testInfo, "/browse?q=zzqx%20no%20such%20book");
    await expect(page.getByRole("heading", { name: "No books found." })).toBeVisible({ timeout: 20_000 });
    await checkLayout(page, testInfo, "no results");
  });
});

// The seed's id for a title, read through the public API the way the app does.
async function bookId(page, title) {
  const response = await page.request.get(`http://127.0.0.1:8010/books?book=${encodeURIComponent(title)}&size=5`);
  const body = await response.json();
  const book = (body.items || []).find(item => item.title === title);
  if (!book) throw new Error(`Seed book not found: ${title}`);
  return book.id;
}
