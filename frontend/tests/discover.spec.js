import { test, expect, GUEST } from "./support/discoverFixture.js";

// Discover redesign (approved by Michael, 10 Dec 2026): the cloth band with genre tabs, one search field, Sort and filters on the find line in every
// state, shelves from GET /discover and one grid for a genre, a search, See all or any filter. The API is mocked from the T88 contract.
const books = (app, params = {}) => app.requests.filter(request => request.path === "/books" && Object.entries(params).every(([name, value]) => request.params[name] === value));
const tiles = page => page.locator(".bv-mybooks-grid .bvb-card--tile");
const shelf = (page, name) => page.getByRole("region", { name, exact: true });

test.describe("signed in", () => {
  test("the band, genre tabs, one search field and the controls line", async ({ page, app }) => {
    await page.goto("/browse");
    await expect(page.getByRole("heading", { level: 1, name: "Discover" })).toBeVisible();
    await expect(page.getByText("Find your next chapter.")).toHaveCount(0);
    const tabs = page.getByRole("tablist", { name: "Genres" });
    await expect(tabs.getByRole("tab").first()).toHaveText("All");
    // All, then the reader's own top five genres from /discover, then "More genres": the other genres are not tabs.
    await expect(tabs.getByRole("tab")).toHaveText(["All", "Fantasy", "Historical fiction", "Literary fiction", "Mystery & crime", "Romance"]);
    await expect(tabs.getByRole("tab", { name: "Science fiction" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More genres" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "All", selected: true })).toBeVisible();
    // One field for titles and authors: no Title/Author switch.
    await expect(page.getByRole("combobox", { name: "Search books by title or author" })).toHaveAttribute("placeholder", "Search books by title or author");
    await expect(page.locator("#bv-search-mode")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Sort and filters/ })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "412 books" })).toBeVisible();
  });

  test("personal shelves come from /discover with their headings, sublines and why lines", async ({ page, app }) => {
    await page.goto("/browse");
    await expect(shelf(page, "For you")).toBeVisible();
    await expect(shelf(page, "For you").getByText("From what you read, finish and love")).toBeVisible();
    for (const heading of ["Because you finished Klara and the Sun", "More by Madeline Miller", "Because you like Fantasy", "Because you like Historical fiction", "New for you", "Short reads for you", "Widely read"]) await expect(shelf(page, heading)).toBeVisible();
    await expect(shelf(page, "Short reads for you").getByText("Under 220 pages")).toBeVisible();
    await expect(shelf(page, "Widely read").getByText("Loved by readers everywhere")).toBeVisible();
    // An empty shelf (or one with no known heading) is dropped.
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(8);
    const lines = shelf(page, "For you").locator(".bvb-card-meta");
    await expect(lines.nth(0)).toHaveText("You like Fantasy");
    await expect(lines.nth(1)).toHaveText("More by Madeline Miller");
    await expect(lines.nth(2)).toHaveText("Because you liked Piranesi");
    await expect(lines.nth(3)).toHaveText("Widely read");
    // Only the For you tiles carry a why line, and the cards need no owned_count, want_count or description.
    await expect(shelf(page, "Widely read").locator(".bvb-card-meta")).toHaveCount(0);
    expect(app.requests.some(request => request.path === "/books" && request.params.size === "20")).toBe(false);
  });

  test("See all opens the grid with the shelf's query, and the filter chips show it", async ({ page, app }) => {
    await page.goto("/browse");
    await shelf(page, "Short reads for you").getByRole("button", { name: /See all/ }).click();
    await expect(page).toHaveURL(/\/browse\?/);
    const params = new URL(page.url()).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ view: "all", for_me: "1", min_pages: "60", max_pages: "220" });
    await expect(tiles(page).first()).toBeVisible();
    await expect.poll(() => books(app, { for_me: "1", min_pages: "60", max_pages: "220" }).length).toBeGreaterThan(0);
    await expect(page.getByRole("group", { name: "Active filters" }).getByRole("button", { name: "Remove Short" })).toBeVisible();
    // Clear all returns to the shelves when no genre or search is set.
    await page.getByRole("group", { name: "Active filters" }).getByRole("button", { name: "Clear all" }).click();
    await expect(shelf(page, "For you")).toBeVisible();
    await expect(page).toHaveURL(/\/browse$/);
  });

  test("a genre shelf's See all keeps the genre tab, and a genre tab shows the grid filtered by tag", async ({ page, app }) => {
    await page.goto("/browse");
    await shelf(page, "Because you like Fantasy").getByRole("button", { name: /See all/ }).click();
    await expect(page.getByRole("tab", { name: "Fantasy", selected: true })).toBeVisible();
    expect(new URL(page.url()).searchParams.get("tag")).toBe("fantasy");
    await page.getByRole("tab", { name: "Mystery & crime" }).click();
    await expect(page).toHaveURL(/tag=mystery_crime/);
    await expect.poll(() => books(app, { tag: "mystery_crime", for_me: "1" }).length).toBeGreaterThan(0);
    await expect(page.getByRole("status").filter({ hasText: "412 books" })).toBeVisible();
    await page.getByRole("tab", { name: "All" }).click();
    await expect(shelf(page, "For you")).toBeVisible();
  });

  test("Sort and filters is there in every state; filtering from the shelves shows the grid and Clear all brings the shelves back", async ({ page, app }) => {
    await page.goto("/browse");
    await page.getByRole("button", { name: /Sort and filters/ }).click();
    const sheet = page.getByRole("dialog", { name: "Sort and filters" });
    for (const heading of ["Sort", "Length", "Published", "Your books"]) await expect(sheet.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(sheet.getByRole("radio", { name: "For you" })).toBeChecked();
    for (const label of ["Widely read", "Newest", "Title"]) await expect(sheet.getByRole("radio", { name: label })).toBeVisible();
    for (const label of ["Short", "Medium", "Long", "Recent", "Classics", "Hide books in My Books"]) await expect(sheet.getByRole("button", { name: label })).toBeVisible();
    await sheet.getByRole("button", { name: "Short" }).click();
    await sheet.getByRole("button", { name: "Recent" }).click();
    await sheet.getByRole("button", { name: "Hide books in My Books" }).click();
    await expect(tiles(page).first()).toBeVisible();
    await expect.poll(() => books(app, { min_pages: "60", max_pages: "220", year_from: "2023", exclude_saved: "true", for_me: "1" }).length).toBeGreaterThan(0);
    await expect(sheet.getByRole("button", { name: /Show 412 books/ })).toBeVisible();
    await sheet.getByRole("button", { name: "Clear all" }).click();
    await sheet.getByRole("button", { name: /Show/ }).click();
    await expect(shelf(page, "For you")).toBeVisible();
    // The count and the Sort and filters button stay on the line in the grid too, with the badge counting filters.
    await page.goto("/browse?min_pages=401&sort=newest");
    await expect(page.getByRole("button", { name: /Sort and filters \(1 active\)/ })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "412 books" })).toBeVisible();
    await expect.poll(() => books(app, { min_pages: "401", sort: "newest" }).length).toBeGreaterThan(0);
  });

  test("the sheet's sort choices go to the catalogue, and Clear all keeps the genre", async ({ page, app }) => {
    await page.goto("/browse?tag=fantasy");
    await page.getByRole("button", { name: /Sort and filters/ }).click();
    const sheet = page.getByRole("dialog", { name: "Sort and filters" });
    await sheet.locator("label.bvb-chip", { hasText: "Widely read" }).click();
    await expect.poll(() => books(app, { tag: "fantasy", sort: "popular" }).length).toBeGreaterThan(0);
    await sheet.locator("label.bvb-chip", { hasText: "Title" }).click();
    await expect.poll(() => books(app, { tag: "fantasy", sort: "title" }).length).toBeGreaterThan(0);
    await sheet.locator("label.bvb-chip", { hasText: "For you" }).click();
    await expect(page).not.toHaveURL(/sort=/);
    await sheet.getByRole("button", { name: "Long" }).click();
    await expect(page).toHaveURL(/min_pages=401/);
    await sheet.getByRole("button", { name: "Clear all" }).click();
    await expect(page).toHaveURL(/tag=fantasy/);
    await expect(page).not.toHaveURL(/min_pages/);
  });

  test("a search sends book=, defaults to Best match, and the field is the only search", async ({ page, app }) => {
    await page.goto("/browse");
    const field = page.getByRole("combobox", { name: "Search books by title or author" });
    await field.fill("ishiguro");
    await field.press("Enter");
    await expect(page).toHaveURL(/book=ishiguro/);
    await expect.poll(() => books(app, { book: "ishiguro" }).length).toBeGreaterThan(0);
    expect(books(app, { book: "ishiguro" }).every(request => request.params.for_me === undefined && request.params.sort === undefined)).toBe(true);
    await page.getByRole("button", { name: /Sort and filters/ }).click();
    const sheet = page.getByRole("dialog", { name: "Sort and filters" });
    await expect(sheet.getByRole("radio", { name: "Best match" })).toBeChecked();
    await expect(sheet.getByRole("radio", { name: "For you" })).toHaveCount(0);
  });

  test("the Goodreads line is for signed-out visitors only (it ends the guest page, after the shelves and after the grid); See all stays on one line on a phone; the tabs wrap on desktop", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/browse");
    await expect(shelf(page, "Because you finished Klara and the Sun")).toBeVisible();
    const link = page.getByRole("link", { name: "Leaving Goodreads? See how moving works" });
    await expect(link).toHaveCount(0);
    for (const button of await page.getByRole("button", { name: /See all/ }).all()) expect(await button.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); return range.getClientRects().length; })).toBe(1);
    await page.goto("/browse?tag=fantasy");
    await expect(tiles(page).first()).toBeVisible();
    await expect(link).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    const tabs = page.getByRole("tablist", { name: "Genres" });
    expect(await tabs.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  });

  test("More genres opens a sheet of every genre, the reader's own first, and several can be ticked to show books in any of them", async ({ page, app }) => {
    await page.goto("/browse");
    const more = page.getByRole("button", { name: "More genres" });
    await more.click();
    const sheet = page.getByRole("dialog", { name: "Genres" });
    await expect(sheet.getByRole("heading", { name: "Your genres", exact: true })).toBeVisible();
    await expect(sheet.getByRole("heading", { name: "All genres", exact: true })).toBeVisible();
    await expect(sheet.getByRole("checkbox")).toHaveCount(28);
    await expect(sheet.getByRole("checkbox").first()).toHaveAccessibleName("Fantasy");
    await expect(sheet.getByRole("button", { name: "Show books", exact: true })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Clear", exact: true })).toBeDisabled();
    await sheet.getByRole("checkbox", { name: "Poetry", exact: true }).check();
    await sheet.getByRole("checkbox", { name: "Fantasy", exact: true }).check();
    await expect(sheet.getByRole("button", { name: "Show books (2 genres)" })).toBeVisible();
    await sheet.getByRole("button", { name: "Show books (2 genres)" }).click();
    await expect(sheet).toBeHidden();
    await expect(more).toBeFocused();
    expect(new URL(page.url()).searchParams.getAll("tag")).toEqual(["poetry", "fantasy"]);
    expect(new URL(page.url()).searchParams.get("tags_match")).toBe("any");
    await expect.poll(() => app.requests.some(request => request.path === "/books" && request.all.getAll("tag").join() === "poetry,fantasy" && request.params.tags_match === "any")).toBe(true);
    const chips = page.getByRole("group", { name: "Active filters" });
    await expect(chips.getByRole("button", { name: "Remove Fantasy" })).toBeVisible();
    await expect(chips.getByRole("button", { name: "Remove Poetry" })).toBeVisible();
    // Removing one leaves a single genre (its tab), and no tags_match.
    await chips.getByRole("button", { name: "Remove Poetry" }).click();
    await expect(page).toHaveURL(/tag=fantasy$/);
    await expect(page.getByRole("tab", { name: "Fantasy", selected: true })).toBeVisible();
    // Several again, then Clear all drops every genre and returns to the shelves.
    await more.click();
    await sheet.getByRole("checkbox", { name: "Poetry", exact: true }).check();
    await sheet.getByRole("button", { name: /Show books/ }).click();
    await chips.getByRole("button", { name: "Clear all" }).click();
    await expect(shelf(page, "For you")).toBeVisible();
    await expect(page).toHaveURL(/\/browse$/);
    // Clear in the sheet unticks everything.
    await more.click();
    await sheet.getByRole("checkbox", { name: "Poetry", exact: true }).check();
    await sheet.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(sheet.getByRole("checkbox", { checked: true })).toHaveCount(0);
  });

  test("a chosen genre that is not in the row appears as the selected tab", async ({ page }) => {
    await page.goto("/browse?tag=poetry");
    await expect(page.getByRole("tab", { name: "Poetry", selected: true })).toBeVisible();
    await expect(page.getByRole("tablist", { name: "Genres" }).getByRole("tab")).toHaveCount(7);
  });

  test("the sheet's checkboxes work from the keyboard, and focus returns to More genres on Escape", async ({ page }) => {
    await page.goto("/browse");
    const more = page.getByRole("button", { name: "More genres" });
    await more.focus(); await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Genres" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("checkbox").first().focus(); await page.keyboard.press("Space");
    await expect(sheet.getByRole("checkbox").first()).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(more).toBeFocused();
  });

  test("cards show display_title as the title and original_title small underneath", async ({ page }) => {
    await page.goto("/browse");
    const card = shelf(page, "For you").locator(".bvb-card--tile").filter({ hasText: "Anna Karenina" });
    await expect(card.getByRole("heading", { name: "Anna Karenina" })).toBeVisible();
    await expect(card.locator(".bv-english-title")).toHaveText("Анна Каренина");
  });

  test("a search with no results keeps today's wording", async ({ page, app }) => {
    app.items = [];
    await page.goto("/browse?book=zzzz");
    await expect(page.getByText("No books found.")).toBeVisible();
    await expect(page.getByText("Try a shorter title, search by author, or remove a genre filter.")).toBeVisible();
  });

  test("a guest answer that started before the access token was renewed is asked for again, and Discover ends on the reader's own shelves", async ({ page, app }) => {
    app.discoverFirstAsGuest = true;
    await page.goto("/browse");
    await expect(shelf(page, "For you")).toBeVisible();
    await expect(shelf(page, "Because you like Fantasy")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Historical fiction" })).toBeVisible();
    // The guest shelves were never shown, and the second answer was asked for once.
    await expect(shelf(page, "Classics")).toHaveCount(0);
    expect(app.requests.filter(request => request.path === "/discover")).toHaveLength(2);
  });

  test("a failed load shows today's error and Try again, and retrying brings the shelves", async ({ page, app }) => {
    app.discoverStatus = 503;
    await page.goto("/browse");
    await expect(page.getByText("The books couldn’t load.")).toBeVisible();
    app.discoverStatus = 200;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(shelf(page, "For you")).toBeVisible();
  });

  test("while the shelves load, each shows cloth cover placeholders and nothing is empty", async ({ page, app }) => {
    app.discoverDelay = 900;
    await page.goto("/browse");
    await expect(page.locator(".bvb-loading-covers .bvb-cover").first()).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Discover" })).toBeVisible();
    await expect(shelf(page, "For you")).toBeVisible();
  });
});

test.describe("guest", () => {
  test.use({ signedIn: false });

  test("the guest page ends with the Goodreads line, after the shelves and after the grid", async ({ page }) => {
    await page.goto("/browse");
    const link = page.getByRole("link", { name: "Leaving Goodreads? See how moving works" });
    await expect(link).toBeVisible();
    await page.goto("/browse?tag=fantasy");
    await expect(tiles(page).first()).toBeVisible();
    await expect(link).toBeVisible();
  });

  test("the guest shelves, no For you, no Your books, and the Goodreads line at the end", async ({ page, app }) => {
    await page.goto("/browse");
    for (const heading of ["Widely read", "Recent", "Short reads", "Classics"]) await expect(shelf(page, heading)).toBeVisible();
    // The guest row is the five most popular genres.
    await expect(page.getByRole("tablist", { name: "Genres" }).getByRole("tab")).toHaveText(["All", "Fantasy", "Mystery & crime", "Romance", "Science fiction", "Thriller"]);
    await expect(shelf(page, "Classics").getByText("At least fifty years old")).toBeVisible();
    await expect(page.getByText("For you", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Leaving Goodreads? See how moving works" })).toBeVisible();
    await page.getByRole("button", { name: /Sort and filters/ }).click();
    const sheet = page.getByRole("dialog", { name: "Sort and filters" });
    await expect(sheet.getByRole("radio", { name: "Widely read" })).toBeChecked();
    await expect(sheet.getByRole("radio", { name: "For you" })).toHaveCount(0);
    await expect(sheet.getByRole("heading", { name: "Your books", exact: true })).toHaveCount(0);
  });

  test("a guest's grid defaults to Widely read and the guest's See all", async ({ page, app }) => {
    await page.goto("/browse");
    await shelf(page, "Classics").getByRole("button", { name: /See all/ }).click();
    expect(new URL(page.url()).searchParams.get("year_to")).toBe(String(GUEST.shelves[3].query.year_to));
    await expect(tiles(page).first()).toBeVisible();
    await expect(page.getByRole("group", { name: "Active filters" }).getByRole("button", { name: "Remove Classics" })).toBeVisible();
    await page.goto("/browse?tag=fantasy");
    await expect.poll(() => books(app, { tag: "fantasy", sort: "popular" }).length).toBeGreaterThan(0);
  });
});
