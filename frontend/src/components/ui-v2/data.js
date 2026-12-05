import { useEffect, useEffectEvent, useState } from "react";
import { getBookById } from "../../api/books.js";
import { prefetchWhenIdle } from "../../api/prefetchQueue.js";
import { earlyAnswer, prefetchRequest, readRequestCache, sharedRequest } from "../../api/requestCache.js";

export function authorLabel(book) {
  return book.authors?.map((author) => author.name).filter(Boolean).join(", ") ||
    "Author not listed";
}

// A subtitle that only repeats the title ("Color Purple" under "The Color Purple") is left out. Both are lowercased with punctuation and a
// leading "the", "a" or "an" removed, and "&" read as "and"; if either contains the other it is a repeat. A real subtitle is kept.
const plain = text => String(text || "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim().replace(/^(the|a|an)\s+/, "");
export function repeatsTitle(title, subtitle) {
  const a = plain(title), b = plain(subtitle);
  return Boolean(a) && Boolean(b) && (a.includes(b) || b.includes(a));
}

export function englishTitle(book) {
  const english = typeof book?.english_title === "string" ? book.english_title.trim() : "";
  if (!english) return null;
  // Hidden when it only repeats the title: an exact match, an edition or format tag ("[audiobook]", "- Gryffindor Edition"), "by {author}".
  // A real translation (a different title) still shows.
  return repeatsTitle(book.title, english) ? null : english;
}

export function formatYear(year) {
  return Number.isInteger(year) && year < 0 ? `${-year} BCE` : String(year);
}

export function validBookId(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function safeReturnTo(value, fallback = "/my-books") {
  if (!value?.startsWith("/") || value.startsWith("//") || value.includes("\\")) return fallback;
  const url = new URL(value, window.location.origin);
  if (url.origin !== window.location.origin ||
      /^\/(login|register|forgot-password|reset-password)(\/|$)/.test(url.pathname)) return fallback;
  return url.pathname + url.search;
}

export function errorText(error, fallback) {
  if (error?.status === 429) return "Too many requests just now. Please try again shortly.";
  if (error?.status >= 500 || error instanceof TypeError) return fallback;
  if (typeof error?.detail === "string") return error.detail;
  if (typeof error?.detail?.message === "string") return error.detail.message;
  return fallback;
}

// Old requests may finish, but may never replace the current screen's data.
// Stale-while-revalidate: an answer seen before (this tab, this session) is shown at once and the request still runs,
// so revisits and Back never start from an empty page. The store is memory only; see api/requestCache.js.
export function useRequest(load, key, enabled = true) {
  const loadCurrent = useEffectEvent(load);
  const [attempt, setAttempt] = useState(0);
  const token = `${key}:${attempt}`;
  const [state, setState] = useState({ token: null, key: null, data: null, error: null });
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    // Shares the request with any prefetch already under way for this key; a failed request is forgotten, so retry asks again.
    // The first read also takes an answer that was started with the account check (api/earlyStart.js), once, instead of asking again.
    const pending = (attempt === 0 ? earlyAnswer(key) : undefined) ?? sharedRequest(key, () => loadCurrent());
    pending.then(
      (data) => { if (active) setState({ token, key, data, error: null }); },
      (error) => { if (active) setState({ token, key, data: null, error }); },
    );
    return () => { active = false; };
  }, [token, enabled, key, attempt]);
  const current = state.token === token;
  // A retry of the same key keeps this page's own last answer on screen while it asks again. It never falls back to an empty page
  // just because a write dropped the shared kept answer (api/requestCache.js), and it is only ever this page's own data.
  const own = !current && state.key === key && state.data != null ? { data: state.data } : null;
  const stale = current ? null : own ?? readRequestCache(key);
  return {
    data: current ? state.data : stale?.data ?? null,
    loading: enabled ? !(current || stale) : !stale,
    error: current ? state.error : null,
    retry: () => setAttempt((value) => value + 1),
  };
}

// Starts the book request ahead of a click; the book page finds the answer in the cache under the same key.
export const prefetchBook = id => prefetchRequest(`book:${id}`, () => getBookById(id));
// A card in view: fetched when the browser is idle, a few at a time (see api/prefetchQueue.js).
export const queueBook = id => prefetchWhenIdle(`book:${id}`, () => getBookById(id));

// The card fields a book page can draw before its own request returns.
export function bookSummary(book) {
  return { id: book.id, title: book.title, subtitle: book.subtitle ?? null, authors: book.authors || [], cover_image_url: book.cover_image_url ?? null,
    published_year: book.published_year ?? null, page_count: book.page_count ?? null, english_title: book.english_title ?? null };
}

export function catalogueResponse(payload) {
  if (!Array.isArray(payload?.items) || !Number.isFinite(Number(payload.total))) {
    throw new Error("Invalid catalogue response.");
  }
  return { ...payload, total: Number(payload.total) };
}


// Names the browser tab after the book once it is known; routes set a generic title first.
export function useDocumentTitle(title) {
  useEffect(() => { if (title) document.title = `${title} · Bookvane`; }, [title]);
}

// Covered books with plain English-alphabet titles first, then the rest in catalogue order.
const plainTitle = title => Boolean(title) && /^[ -~\u2018\u2019\u201C\u201D\u2013\u2014]+$/.test(title);
// Stable first-impression order: covered books with plain titles first, then the rest in catalogue order.
export function firstImpressionOrder(items) {
  const rank = book => (book.cover_image_url ? 0 : 2) + (plainTitle(book.title) ? 0 : 1);
  return items.map((book, index) => ({ book, index })).sort((a, b) => rank(a.book) - rank(b.book) || a.index - b.index).map(({ book }) => book);
}
