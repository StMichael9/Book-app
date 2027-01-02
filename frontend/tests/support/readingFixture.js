import { test as base } from "@playwright/test";
import { GENRES } from "./genres.js";

// The reading page (/my-books/101) with every API call mocked from the contract: Hellbent by Gregg Hurwitz, page 380 of 406, three notes,
// day history, and a club. `state` is mutable: a test sets the state it wants before it opens the page and reads what the app sent after.
export const BOOK = { id: 1, title: "Hellbent", authors: [{ id: 1, name: "Gregg Hurwitz" }], tags: [], cover_image_url: null, cover_color: "#7a1f1f", page_count: 406, english_title: null };
const NEXT = { id: 2, title: "Klara and the Sun", authors: [{ id: 2, name: "Kazuo Ishiguro" }], tags: [], cover_image_url: null, page_count: 303, english_title: null };
export const NOTES = [
  "This book was sensational. Evan’s hardened armour is slowly falling apart, revealing pieces of humanity.",
  "Mia got Evan out of character, and he said things that sent Joey running.",
  "Evan becoming more of a father figure: who he needs to be for Joey, and what Jack was for him.",
  "A fourth thought, so See all has something to show.",
];
// Each note is its own record with the page and day it was written at (the reading response carries `notes`; `note` is their joined text).
const NOTE_AT = [[350, "2026-12-01"], [360, "2026-12-04"], [370, "2026-12-06"], [380, "2026-12-07"]];
export const NOTE_METAS = ["p. 350 · 1 Dec", "p. 360 · 4 Dec", "p. 370 · 6 Dec", "p. 380 · 7 Dec"];
export const notesFor = texts => texts.map((text, index) => ({ id: index + 1, text, written_at: `${NOTE_AT[index % 4][1]}T10:00:00Z`, edited_at: null, progress_unit: "pages", progress_value: NOTE_AT[index % 4][0] }));
const DAYS = [[26, "2026-11-26", 274], [28, "2026-11-28", 313], [1, "2026-12-01", 350], [4, "2026-12-04", 360], [7, "2026-12-07", 380]]
  .map(([, day, last], index, all) => ({ day, unit: "pages", first_value: index ? all[index - 1][2] : 240, last_value: last }));
const attempt = (changes = {}) => ({ id: "a1", state: "reading", started_on: "2026-11-13", ended_on: null, progress_unit: "pages", progress_value: 380, total_pages: 406,
  note: NOTES.join("\n\n"), notes: notesFor(NOTES), reaction: null, updated_at: "2026-12-07T10:00:00Z", ...changes });
const entry = (changes = {}) => ({ id: 101, book_id: 1, book: BOOK, is_owned: true, is_wanted: false, version: 3, reading_state: "reading", private_title: null, private_author: null,
  save_note: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-12-07T10:00:00Z", ...changes });

export const test = base.extend({
  app: [async ({ page, baseURL }, provide) => {
    const state = { entry: entry(), attempt: attempt(), history: [], days: DAYS, loans: [], pins: [], clubs: [], requests: [], patches: [], noteWrites: [], noteFails: false, errors: [], readOnly: false, hold: null,
      nextRead: true, editions: [], list: [{ id: 7, name: "Thrillers", book_count: 2, has_book: false, covers: [] }] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.pathname === "/cover.svg") return route.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='120' height='180'/>" });
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), method = request.method();
      const body = ["POST", "PUT", "PATCH"].includes(method) && request.postData() ? request.postDataJSON() : null;
      state.requests.push({ path, method, body, search: url.search });
      const reply = (status, json) => route.fulfill({ status, json });
      if (path === "/auth/refresh") return reply(200, {});
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/genres") return reply(200, GENRES);
      if (path === "/autocomplete/tags/batch") return reply(200, []);
      if (path === "/me/profile") return reply(200, { display_name: "Rae", bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: !state.readOnly, contract_version: 1, features: { reading_actions: true, private_context: true, privacy_controls: true, library_import: true, next_read: state.nextRead } });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/library") return reply(200, { items: [state.entry, { ...entry({ id: 102, book_id: 2, reading_state: null, is_wanted: true }), book: NEXT }], counts: { all: 2, owned: 1, want: 1, reading: 1, paused: 0, finished: 0, dnf: 0 }, total: 2, next_cursor: null, facets: {}, index: null });
      if (path === "/me/library/lookup") return reply(200, { items: body.book_ids.map(id => ({ book_id: id, entry_id: id === 1 ? 101 : null, version: state.entry.version, is_owned: state.entry.is_owned, is_wanted: state.entry.is_wanted, reading_state: state.entry.reading_state })) });
      if (path === "/me/up-next") return reply(200, state.pins);
      if (path === "/me/stats") return reply(200, { year: 2026, books_finished: 0, pages_read: 0, by_month: Array(12).fill(0), top_genres: [], biggest_month: null });
      if (path === "/me/lists") return reply(200, state.list);
      if (path === "/me/library/101/reading") return reply(200, { entry: state.entry, current_attempt: state.attempt, editions: state.editions, progress_days: state.days, imported_sources_count: 0 });
      if (path === "/me/library/101/attempts") return reply(200, { items: state.history, next_cursor: null });
      if (path === "/me/reading-attempts/a1" && method === "PATCH") {
        state.patches.push(body);
        if (state.hold) await state.hold;
        const { expected_version: _version, ...changes } = body;
        state.attempt = { ...state.attempt, ...changes, updated_at: "2026-12-08T09:00:00Z" };
        state.entry = { ...state.entry, version: state.entry.version + 1, reading_state: state.attempt.state };
        return reply(200, { entry: state.entry, attempt: state.attempt });
      }
      if (path === "/me/library/102/reading") return reply(200, { entry: { ...entry({ id: 102, book_id: 2, reading_state: null, is_wanted: true }), book: NEXT }, current_attempt: null, editions: [], progress_days: [], imported_sources_count: 0 });
      const joined = () => { state.attempt.note = state.attempt.notes.map(note => note.text).join("\n\n") || null; };
      if (path === "/me/reading-attempts/a1/notes" && method === "POST") {
        state.noteWrites.push({ method, path, body });
        if (state.noteFails) return reply(500, { detail: "no" });
        const made = { id: Math.max(0, ...state.attempt.notes.map(note => note.id)) + 1, text: body.text, written_at: "2026-12-08T09:00:00Z", edited_at: null, progress_unit: state.attempt.progress_unit, progress_value: state.attempt.progress_value };
        state.attempt.notes.push(made); joined();
        return reply(200, made);
      }
      const noteRoute = /^\/me\/reading-notes\/(\d+)$/.exec(path);
      if (noteRoute && ["PATCH", "DELETE"].includes(method)) {
        state.noteWrites.push({ method, path, body });
        if (state.noteFails) return reply(500, { detail: "no" });
        const found = state.attempt.notes.find(note => note.id === Number(noteRoute[1]));
        if (method === "DELETE") state.attempt.notes = state.attempt.notes.filter(note => note !== found);
        else found.text = body.text;
        joined();
        return method === "DELETE" ? route.fulfill({ status: 204, body: "" }) : reply(200, found);
      }
      if (/^\/me\/reading-attempts\/[0-9a-f-]{36}$/.test(path) && method === "PUT") { state.started = body; return reply(200, { entry: { ...entry({ id: body.entry_id, book_id: 2, reading_state: "reading" }), book: NEXT }, attempt: attempt({ id: path.split("/").pop(), started_on: body.started_on, progress_value: null, note: null }) }); }
      if (path === "/me/library/101" && method === "PATCH") {
        const { expected_version: _version, ...changes } = body;
        state.entry = { ...state.entry, ...changes, version: state.entry.version + 1 };
        return reply(200, state.entry);
      }
      if (path === "/me/library/101" && method === "DELETE") return reply(204, null);
      if (path === "/me/loans" && method === "GET") return reply(200, { items: state.loans.filter(loan => (url.searchParams.get("state") === "closed") === Boolean(loan.ended_on)) });
      if (path === "/me/clubs") return reply(200, { items: state.clubs });
      if (/\/description$/.test(path)) return reply(404, { detail: "Not found" });
      if (path === "/books/1") return reply(200, { ...BOOK, description: "A hard man learns what he is for.", published_year: 2022, isbn13: null });
      state.errors.push(`Unhandled ${method} ${path}`);
      return reply(404, { detail: "Not found" });
    });
    await provide(state);
  }, { auto: true }],
});

export const withClub = state => { state.clubs = [{ id: 5, name: "Thursday Readers", color: "#3f6b52", role: "member", member_count: 7, current_book: { club_book_id: 11, book_id: 1, title: "Hellbent", cover: null, page_count: 406 }, next_checkpoint: { unit: "pages", value: 392, due_on: "2026-12-11" }, my_progress: null }]; };
export const finished = state => { state.attempt = attempt({ state: "finished", ended_on: "2026-12-08", progress_value: 406 }); state.entry = entry({ reading_state: "finished" }); };
export const paused = state => { state.attempt = attempt({ state: "paused" }); state.entry = entry({ reading_state: "paused" }); };
export const notStarted = state => { state.attempt = null; state.entry = entry({ reading_state: null, is_wanted: true, is_owned: false }); state.days = []; };
export const longTitle = state => { state.entry = entry({ book: { ...BOOK, title: "The Extraordinarily Long and Winding Title of a Book That Keeps Going Past Every Sensible Line, Volume the Second" } }); };
export const history = state => { state.history = [{ id: "p1", state: "finished", started_on: "2024-03-02", ended_on: "2024-03-29", reaction: "liked", note: null }]; };
