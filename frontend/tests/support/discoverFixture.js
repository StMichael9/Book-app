import { test as base } from "@playwright/test";
import { installGenres } from "./genres.js";

// Discover with the API mocked from the T88 contract (rev 2): GET /discover shelves (personal, with `reason` objects, or the guest shelves) and the new
// GET /books parameters (sort, min_pages, max_pages, year_from, year_to, exclude_saved, for_me, author search). Cards carry no owned_count,
// want_count or description (T88 drops them). Browser fixtures only: nothing here reaches a server.
export const NOW = new Date("2026-12-10T10:00:00");
const AUTHORS = ["Susanna Clarke", "Madeline Miller", "Kazuo Ishiguro", "N. K. Jemisin", "Ursula K. Le Guin", "Claire Keegan", "Donna Tartt", "Sally Rooney"];
export const card = (id, extra = {}) => ({ id, title: `Book ${id}`, subtitle: null, authors: [{ id: 300 + (id % 8), name: AUTHORS[id % 8] }], tags: [], cover_image_url: null, page_count: 100 + (id * 37) % 500, published_year: 1960 + (id * 7) % 66, english_title: null, ...extra });
const run = (from, count, extra) => Array.from({ length: count }, (_, index) => card(from + index, typeof extra === "function" ? extra(index) : extra));

export const PERSONAL = {
  personal: true, reader: true,
  genres: [["fantasy", "Fantasy"], ["historical_fiction", "Historical fiction"], ["literary_fiction", "Literary fiction"], ["mystery_crime", "Mystery & crime"], ["romance", "Romance"]].map(([key, label]) => ({ key, label })),
  shelves: [
    { key: "for_you", items: [
      card(1, { title: "Piranesi", reason: { kind: "genre", ref: { key: "fantasy", label: "Fantasy" } } }), card(2, { title: "Circe", reason: { kind: "author", ref: { id: 302, name: "Madeline Miller" } } }),
      card(3, { title: "The Left Hand of Darkness", reason: { kind: "like", ref: { id: 9, title: "Piranesi" } } }), card(4, { title: "The Fifth Season", reason: { kind: "popular" } }), card(5, { title: "Анна Каренина", display_title: "Anna Karenina", original_title: "Анна Каренина" }), ...run(6, 7)], query: { for_me: 1 } },
    { key: "because_finished", ref: { book: { id: 9, title: "Klara and the Sun" } }, items: run(20, 8), query: { for_me: 1, tag: "literary_fiction" } },
    { key: "more_by", ref: { author: { id: 302, name: "Madeline Miller" } }, items: run(30, 6), query: { for_me: 1, author: "Madeline Miller" } },
    { key: "genre", ref: { tag: { key: "fantasy", label: "Fantasy" } }, items: run(40, 8), query: { for_me: 1, tag: "fantasy" } },
    { key: "genre", ref: { tag: { key: "historical_fiction", label: "Historical fiction" } }, items: run(50, 8), query: { for_me: 1, tag: "historical_fiction" } },
    { key: "recent_for_you", items: run(60, 8, { published_year: 2025 }), query: { for_me: 1, year_from: 2023 } },
    { key: "short_for_you", items: run(70, 8, { page_count: 180 }), query: { for_me: 1, min_pages: 60, max_pages: 220 } },
    { key: "widely_read", items: run(80, 8), query: { sort: "popular" } },
    { key: "empty_one", items: [], query: {} },
  ],
};
export const GUEST = {
  personal: false, reader: false,
  genres: [["fantasy", "Fantasy"], ["mystery_crime", "Mystery & crime"], ["romance", "Romance"], ["science_fiction", "Science fiction"], ["thriller", "Thriller"]].map(([key, label]) => ({ key, label })),
  shelves: [
    { key: "widely_read", items: run(80, 8), query: { sort: "popular" } },
    { key: "recent", items: run(60, 8, { published_year: 2025 }), query: { year_from: 2023 } },
    { key: "short", items: run(70, 8, { page_count: 180 }), query: { min_pages: 60, max_pages: 220 } },
    { key: "classics", items: run(90, 8, { published_year: 1950 }), query: { year_to: 1976 } },
  ],
};

// `signedIn` picks the session. Every /books and /discover call is recorded in `state.requests` (path and params).
export const test = base.extend({
  signedIn: [true, { option: true }],
  app: [async ({ page, baseURL, signedIn }, provide) => {
    const state = { errors: [], requests: [], discover: signedIn ? PERSONAL : GUEST, discoverStatus: 200, discoverDelay: 0, booksStatus: 200, booksTotal: 412, items: run(100, 20), genres: {} };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.clock.setFixedTime(NOW);
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      state.requests.push({ path, params: Object.fromEntries(url.searchParams), all: url.searchParams });
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/health") return reply(200, { status: "ok" });
      if (path === "/auth/refresh") return signedIn ? reply(200, {}) : reply(401, { detail: "Not signed in" });
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true } });
      if (path === "/me/profile") return reply(200, { display_name: "Saint", bio: null, initials: "S", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/library/lookup") return reply(200, { items: [] });
      if (path === "/me/library") return reply(200, { items: [], counts: { all: 0, owned: 0, want: 0, reading: 0, paused: 0, finished: 0, dnf: 0 }, total: 0, next_cursor: null });
      if (path === "/me/loans" || path === "/me/clubs") return reply(200, { items: [] });
      if (path === "/me/for-you") return reply(200, { items: [], has_preferences: false });
      if (path === "/discover") {
        if (state.discoverDelay) await new Promise(done => setTimeout(done, state.discoverDelay));
        // `discoverFirstAsGuest`: the first answer is the guest shelves, as when the request started before an expired access token was renewed.
        if (state.discoverFirstAsGuest && !state.discoverGuestSent) { state.discoverGuestSent = true; return reply(200, GUEST); }
        return state.discoverStatus === 200 ? reply(200, state.discover) : reply(state.discoverStatus, { detail: "boom" });
      }
      if (path === "/books") {
        if (state.booksStatus !== 200) return reply(state.booksStatus, { detail: "boom" });
        const size = Number(url.searchParams.get("size")) || 20, total = url.searchParams.get("book") ? 3 : state.booksTotal;
        return reply(200, { items: state.items.slice(0, Math.min(size, total)), total, page: Number(url.searchParams.get("page")) || 1, size });
      }
      if (path === "/books/more") return reply(200, []);
      const one = path.match(/^\/books\/(\d+)$/);
      if (one) return reply(200, { ...card(Number(one[1])), description: null });
      return reply(404, { detail: "Not found" });
    });
    await installGenres(page, state.genres);
    await provide(state);
  }, { auto: true }],
});
export { expect } from "@playwright/test";
