// What Discover asks the catalogue for, from the address. Shared by the page and by the early start (api/earlyStart.js), so both
// make the same request under the same cache key. The address carries the catalogue's own parameters (tag, sort, for_me, min_pages,
// max_pages, year_from, year_to, exclude_saved), so a shelf's "See all" is just its `query` written into the address.
const SORTS = ["popular", "newest", "title"];
const count = (params, name) => { const value = params.get(name); return /^\d{1,5}$/.test(value || "") ? Number(value) : null; };

// Length and Published are named by the numbers they send (Discover brief, 10 Dec 2026).
export const LENGTHS = [["short", "Short", 60, 220], ["medium", "Medium", 221, 400], ["long", "Long", 401, null]];
export const thisYear = () => new Date().getFullYear();
export const publishedOptions = () => [["recent", "Recent", { year_from: thisYear() - 3 }], ["classics", "Classics", { year_to: thisYear() - 50 }]];

export function readBrowseQuery(params, signedIn) {
  const book = params.get("book") || "";
  const author = params.get("author") || "";
  // A shared link can carry ?q= : one phrase that is looked for in titles and authors.
  const query = (params.get("q") || "").trim();
  const tags = [...new Set(params.getAll("tag").filter(Boolean))];
  // Several genres mean "any of them" when the address says so (Discover sends it); without it they keep the catalogue's old "all of them".
  const tagsMatch = tags.length > 1 && params.get("tags_match") === "any" ? "any" : null;
  const page = Math.max(1, parseInt(params.get("page"), 10) || 1);
  // An author in the address is a filter (More by …), not a typed search; only a title or phrase is a search.
  const searching = Boolean(book || query);
  const all = params.get("view") === "all";
  const minPages = count(params, "min_pages"), maxPages = count(params, "max_pages"), yearFrom = count(params, "year_from"), yearTo = count(params, "year_to");
  const hideSaved = signedIn && params.get("exclude_saved") === "true";
  // For you (signed in) and Widely read (guests) are the defaults; a search defaults to Best match. A guest has no For you.
  const asked = params.get("sort");
  const forMe = signedIn && !searching && params.get("for_me") === "1";
  const defaultSort = searching ? "best" : signedIn ? "for_you" : "popular";
  const sort = SORTS.includes(asked) ? asked : forMe ? "for_you" : defaultSort;
  return { book, author, query, tags, tagsMatch, page, searching, all, minPages, maxPages, yearFrom, yearTo, hideSaved, sort, defaultSort };
}

// The filters that turn the shelves into one grid (a different sort does too: the shelves have no order to change).
export const narrowedBy = browse => Boolean(browse.author) || browse.minPages != null || browse.maxPages != null || browse.yearFrom != null || browse.yearTo != null || browse.hideSaved;
export const showsGrid = browse => browse.all || browse.searching || browse.tags.length > 0 || narrowedBy(browse) || browse.sort !== browse.defaultSort || browse.page > 1;

// Personalized ordering and in-flight requests belong to one session, not to every account that is signed in in this app.
export const browseScope = (signedIn, generation, preferencesVersion, shelfRevision) => (signedIn ? `session:${generation}:${preferencesVersion}:${shelfRevision}` : "public");
export const browseKey = (scope, queryKey, preferencesVersion) => `browse:${scope}:${queryKey}:${preferencesVersion}`;
// `again` is 0 for the first ask (the one the early start and the prefetch make under this key) and 1 for the one re-ask a signed-in reader makes.
export const discoverKey = (scope, preferencesVersion, again = 0) => `discover:${scope}:${preferencesVersion}:${again}`;

// Guests default to Widely read (sort=popular, as the Discover brief approved by Michael 10 Dec), signed-in readers to For you (for_me=1).
export function browseRequestParams(query, cacheScope) {
  const signedIn = cacheScope !== "public";
  return {
    book: query.book, author: query.author, q: query.query, tags: query.tags, page: query.page, size: 20, cacheScope,
    ...(SORTS.includes(query.sort) ? { sort: query.sort } : {}),
    ...(signedIn && query.sort === "for_you" ? { for_me: true } : {}),
    ...(query.minPages != null ? { min_pages: query.minPages } : {}), ...(query.maxPages != null ? { max_pages: query.maxPages } : {}),
    ...(query.yearFrom != null ? { year_from: query.yearFrom } : {}), ...(query.yearTo != null ? { year_to: query.yearTo } : {}),
    ...(query.hideSaved ? { exclude_saved: true } : {}), ...(query.tagsMatch ? { tags_match: query.tagsMatch } : {}),
  };
}
