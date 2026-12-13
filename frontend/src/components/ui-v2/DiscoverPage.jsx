import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Search, SlidersHorizontal, X } from "lucide-react";
import { getBooks, getDiscover, getMoreBooks, resolveWork } from "../../api/books.js";
import { ManualBookLink } from "../reading/ExtendedCatalogue.jsx";
import { Plus } from "lucide-react";
import { BookCard, Button, Chip, ChipChoiceGroup, ChipRow, Empty, Loading, Sheet, Tabs, useIsPhone } from "../blocks/index.js";
import WorkCard from "./WorkCard.jsx";
import SearchSuggest from "./SearchSuggest.jsx";
import AuthorLinks from "./AuthorLinks.jsx";
import { mergeResults, normalTitle, rankAll } from "./searchMerge.js";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { SWITCH_DISCOVER } from "./findabilityCopy.js";
import { useReader } from "./readerState.js";
import { bookSummary, catalogueResponse, errorText, firstImpressionOrder, prefetchBook, queueBook, useRequest } from "./data.js";
import { useGenres } from "./useGenres.js";
import { LENGTHS, browseKey, browseRequestParams, browseScope, discoverKey, narrowedBy, publishedOptions, readBrowseQuery, showsGrid } from "./browseQuery.js";
import { reasonLine, seeAllSearch, shelfHeading, SHELF_SUBLINES } from "./discoverShelves.js";
import { trackEvent } from "./events.js";
import { ActionLink, EnglishTitle, TextLink } from "./primitives.jsx";
import "../../styles/ui-v2/library.css";
import "../../styles/ui-v2/home.css";
import "../../styles/ui-v2/discover.css";

// The save mark's screen-reader hint, said once for the page and read with every tile's mark (approved by Michael 6 Dec 2026).
const MARK_NOTE = "Tap the mark to save a book to Want to read.", MARK_NOTE_ID = "bv-discover-mark-note";
const books = count => `${count.toLocaleString()} ${count === 1 ? "book" : "books"}`;

// One tile: the BookCard with the save mark (Want to read) on the cover. The book is warmed while the pointer, a touch or the focus is near.
export function Tile({ book, line, priority, from, noteId }) {
  const library = useUserBooks(), reader = useReader(), node = useRef(null);
  useEffect(() => {
    if (!node.current || typeof IntersectionObserver === "undefined" || !Number.isSafeInteger(book.id)) return undefined;
    const observer = new IntersectionObserver(entries => { if (entries.some(item => item.isIntersecting)) { queueBook(book.id); observer.disconnect(); } });
    observer.observe(node.current);
    return () => observer.disconnect();
  }, [book.id]);
  const warm = () => prefetchBook(book.id);
  const card = { ...book, cover_image_url: book.cover_image_url ?? book.cover_url };
  // The card's title is the English one when the book has it (display_title); the book's own title sits small underneath (original_title).
  const shown = book.display_title ? { ...card, title: book.display_title } : card;
  return <li ref={node} onPointerEnter={warm} onTouchStart={warm} onFocus={warm}>
    <BookCard coverMotion book={shown} priority={priority} to={`/book/${book.id}`} state={{ browseFrom: from, book: bookSummary(book) }} authors={<AuthorLinks authors={book.authors || []} />} note={book.display_title ? (book.original_title ? <p className="bv-english-title">{book.original_title}</p> : null) : <EnglishTitle book={book} />} meta={line || undefined}
      mark={{ describedBy: noteId, pressed: Boolean(library.booksById[book.id]?.is_wanted ?? library.booksById[book.id]?.status === "want"), onToggle: () => { if (!reader.busyIds.includes(book.id) && !library.readOnly) reader.saveBook(card, "want"); } }} />
  </li>;
}

// Which of the visible books the reader already has: asked once per set of books, as everywhere else.
export function useShelfState(ids) {
  const auth = useAuth(), library = useUserBooks(), { mode, loadVisibleBooks } = library, key = ids.join(",");
  useEffect(() => { if (auth.isAuthenticated && mode === "v3" && ids.length) loadVisibleBooks(ids).catch(() => {}); }, [auth.isAuthenticated, auth.sessionGeneration, mode, loadVisibleBooks, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const reader = useReader();
  return ids.map(id => reader.saveErrors[id]).find(Boolean);
}

function Shelves({ data, from, onSeeAll }) {
  const shelves = (data?.shelves || []).filter(shelf => shelf.items?.length && shelfHeading(shelf));
  const failed = useShelfState(shelves.flatMap(shelf => shelf.items.map(item => item.id)));
  return <div className="bv-discover-shelves">
    {shelves.map((shelf, shelfIndex) => {
      const heading = shelfHeading(shelf), subline = SHELF_SUBLINES[shelf.key], head = shelfIndex === 0;
      return <section key={`${shelf.key}:${shelf.ref?.book?.id ?? shelf.ref?.author?.id ?? shelf.ref?.tag?.key ?? ""}`} className="bv-discover-shelf" aria-labelledby={`bv-shelf-${shelf.key}-${shelf.ref?.tag?.key ?? shelf.ref?.author?.id ?? shelf.ref?.book?.id ?? ""}`}>
        <div className="bv-discover-shelfhead">
          <div><h2 id={`bv-shelf-${shelf.key}-${shelf.ref?.tag?.key ?? shelf.ref?.author?.id ?? shelf.ref?.book?.id ?? ""}`}>{heading}</h2>{subline && <p className="bv-discover-subline">{subline}</p>}</div>
          <Button kind="text" size="compact" onClick={() => onSeeAll(shelf)} aria-label={`See all: ${heading}`}>See all</Button>
        </div>
        <ul className="bv-home-shelf">{shelf.items.map((item, index) => <Tile key={item.id} book={item} noteId={MARK_NOTE_ID} priority={head && index < 6} from={from} line={shelf.key === "for_you" ? reasonLine(item.reason) : null} />)}</ul>
      </section>;
    })}
    {failed && <p className="bv-home-error" role="alert">{failed}</p>}
  </div>;
}

function GuestNoResults({ search }) {
  useEffect(() => { trackEvent("guest_search_empty"); }, [search]);
  return <div className="bv-guest-noresults"><p>Can’t find it here? With a free account you can add any book to your library yourself.</p>
    <div className="bv-form-actions"><ActionLink to={`/register?${new URLSearchParams({ src: "noresults", returnTo: `/browse?${search}` })}`}>Create free account</ActionLink>
      <ActionLink variant="secondary" to={`/login?${new URLSearchParams({ returnTo: `/browse?${search}` })}`}>Sign in</ActionLink></div></div>;
}

const Heading = ({ id, children }) => <h3 className="bv-mybooks-grouphead" id={id}>{children}</h3>;

// The body of the Sort and filters sheet: Sort, Length, Published and (signed in) Your books. Choosing changes the list at once.
function DiscoverFilters({ browse, signedIn, onSort, onLength, onPublished, onHideSaved }) {
  const sorts = [...(browse.searching ? [["best", "Best match"]] : signedIn ? [["for_you", "For you"]] : []), ["popular", "Widely read"], ["newest", "Newest"], ["title", "Title"]];
  const published = publishedOptions();
  const lengthOn = ([, , min, max]) => browse.minPages === min && browse.maxPages === max;
  const publishedOn = ([, , range]) => (range.year_from != null ? browse.yearFrom === range.year_from && browse.yearTo == null : browse.yearTo === range.year_to && browse.yearFrom == null);
  return <div className="bv-mybooks-filters">
    <section aria-labelledby="bv-discover-sort"><Heading id="bv-discover-sort">Sort</Heading>
      <ChipChoiceGroup label="Sort books" name="sort" value={browse.sort} onChange={onSort} options={sorts.map(([value, label]) => ({ value, label }))} /></section>
    <section aria-labelledby="bv-discover-length"><Heading id="bv-discover-length">Length</Heading>
      <ChipRow label="Length">{LENGTHS.map(option => <Chip key={option[0]} selected={lengthOn(option)} onClick={() => onLength(option)}>{option[1]}</Chip>)}</ChipRow></section>
    <section aria-labelledby="bv-discover-published"><Heading id="bv-discover-published">Published</Heading>
      <ChipRow label="Published">{published.map(option => <Chip key={option[0]} selected={publishedOn(option)} onClick={() => onPublished(option)}>{option[1]}</Chip>)}</ChipRow></section>
    {signedIn && <section aria-labelledby="bv-discover-yours"><Heading id="bv-discover-yours">Your books</Heading>
      <ChipRow label="Your books"><Chip selected={browse.hideSaved} onClick={onHideSaved}>Hide books in My Books</Chip></ChipRow></section>}
  </div>;
}

// "More genres": every genre as a checkbox, the reader's own first. The choice is applied with "Show books".
function GenresSheet({ open, onClose, genres, own, chosen, onApply }) {
  const [picked, setPicked] = useState(chosen);
  const [seen, setSeen] = useState(open);
  if (open !== seen) { setSeen(open); if (open) setPicked(chosen); }
  const toggle = key => setPicked(current => (current.includes(key) ? current.filter(item => item !== key) : [...current, key]));
  const mine = own.filter(genre => genres.some(item => item.key === genre.key));
  const rest = genres.filter(genre => !mine.some(item => item.key === genre.key));
  const group = (id, heading, list) => list.length > 0 && <section aria-labelledby={id}><Heading id={id}>{heading}</Heading>
    <ul className="bvb-rows">{list.map(genre => <li key={genre.key} className="bvb-row"><label className="bvb-row-main bvb-tap bv-genre-check">
      <input type="checkbox" checked={picked.includes(genre.key)} onChange={() => toggle(genre.key)} /><span className="bvb-row-text"><span className="bvb-row-title">{genre.label}</span></span></label></li>)}</ul></section>;
  return <Sheet open={open} onClose={onClose} title="Genres" bare>
    <div className="bv-mybooks-filters">{group("bv-genres-yours", "Your genres", mine)}{group("bv-genres-all", "All genres", rest)}</div>
    <div className="bvb-sheet-actions"><Button kind="primary" onClick={() => onApply(picked)}>{picked.length ? `Show books (${picked.length} ${picked.length === 1 ? "genre" : "genres"})` : "Show books"}</Button>
      <Button kind="text" disabled={!picked.length} onClick={() => setPicked([])}>Clear</Button></div>
  </Sheet>;
}

export function BrowsePage() {
  const auth = useAuth();
  const library = useUserBooks();
  const reader = useReader();
  const phone = useIsPhone();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryKey = params.toString();
  const { genres, labelFor } = useGenres();
  const browse = readBrowseQuery(params, auth.isAuthenticated);
  const { book, author, query, tags, page, searching } = browse;
  const typed = book || query;
  const [searchDraft, setSearchDraft] = useState({ typed, value: typed });
  if (searchDraft.typed !== typed) setSearchDraft({ typed, value: typed });
  // Back and Forward put the search box back to what the address says. The router can skip rendering an in-between page when the reader
  // goes Back quickly, and then the box would keep the text typed on a page it never showed (empty, with the results of a search).
  useEffect(() => {
    const follow = () => { const read = readBrowseQuery(new URLSearchParams(window.location.search), false), now = read.book || read.query; setSearchDraft({ typed: now, value: now }); };
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);
  const draft = searchDraft.value;
  const setDraft = value => setSearchDraft(current => ({ ...current, value }));
  const [sheet, setSheet] = useState(false), [genreSheet, setGenreSheet] = useState(false);
  const moreButton = useRef(null);
  // "Start with one book" on the landing page arrives here with the search field focused.
  useEffect(() => { if (location.state?.focusSearch) document.getElementById("bv-search-query")?.focus(); }, [location.state]);
  const grid = showsGrid(browse), narrowed = narrowedBy(browse);
  const scope = browseScope(auth.isAuthenticated, auth.sessionGeneration, reader.preferencesVersion, 0);
  // The shelves ("All", no search, no filters) come from /discover; anything else is one grid from /books. The count line always has a total.
  // An answer started before the access token was renewed can come back as the guest shelves (the API treats an expired token as no account,
  // and says so with reader:false). When a signed-in reader is holding one, it is asked for once more under its own key, and the guest answer is never shown or kept for them.
  const [recheck, setRecheck] = useState(0);
  const shelfRequest = useRequest(() => getDiscover({ cacheScope: scope }), discoverKey(scope, reader.preferencesVersion, recheck), !auth.isLoading && !grid);
  const guestAnswer = auth.isAuthenticated && !auth.isLoading && shelfRequest.data?.reader === false && recheck === 0;
  if (guestAnswer) setRecheck(1);
  const everything = useRequest(async () => catalogueResponse(await getBooks({ size: 1, sort: "popular", cacheScope: scope })), `browse-total:${scope}`, !auth.isLoading && !grid);
  const request = useRequest(async () => catalogueResponse(await getBooks(browseRequestParams(browse, scope))), browseKey(scope, queryKey, reader.preferencesVersion), !auth.isLoading && grid);
  const guestOrder = !auth.isAuthenticated && !searching && browse.sort === "popular" && !narrowed;
  const items = guestOrder ? firstImpressionOrder(request.data?.items || []) : request.data?.items || [];
  const total = grid ? request.data?.total || 0 : everything.data?.total ?? null;
  const size = Number(request.data?.size) || 20;
  const pages = Math.max(1, Math.ceil((request.data?.total || 0) / size));
  const unfilteredSearch = Boolean(typed) && page === 1 && !tags.length && !narrowed && browse.sort === browse.defaultSort && grid;
  // One list: our books first, then the ones found beyond the catalogue, in the same grid and with no label.
  const merging = unfilteredSearch;
  const more = useRequest(() => getMoreBooks({ book, q: query }), `more:${queryKey}`, merging && !auth.isLoading);
  const morePending = merging && more.loading;
  // Nothing moves after the first paint. With an exact title match among our own results the list shows at once and the rest
  // is added below it. Without one, the list waits (behind "Searching…", for at most the 1.5 s the other answer is given) and
  // is then ranked once.
  const exact = Boolean(typed) && items.some(card => normalTitle(card.title) === normalTitle(typed));
  const ready = merging && !request.loading && !request.error;
  const hold = ready && !exact && morePending;
  const shown = !ready ? items : hold ? [] : exact ? mergeResults(items, more.data || [], typed) : rankAll(items, more.data || [], typed);
  const checkingSearch = auth.isAuthenticated && unfilteredSearch && library.loading;
  const incompleteSearch = auth.isAuthenticated && unfilteredSearch && Boolean(library.error);
  // Without the extended catalogue, a writable reader can still keep a missing book privately.
  const canAddMissing = auth.isAuthenticated && library.readingActions && !library.readOnly && Boolean(typed.trim() || author.trim());
  // The grid keeps room for one more row while the rest of the results are on their way, so nothing below it moves.
  const gridNode = useRef(null);
  useLayoutEffect(() => {
    const node = gridNode.current;
    if (!node) return;
    if (!morePending) { node.style.minHeight = ""; return; }
    if (!node.style.minHeight) node.style.minHeight = `${Math.ceil(node.getBoundingClientRect().height + (node.firstElementChild?.getBoundingClientRect().height || 0) + 28)}px`;
  });
  const [opening, setOpening] = useState({ busy: new Set(), gone: new Set(), failed: {} });
  async function openWork(card) {
    if (opening.busy.has(card.work_key)) return;
    setOpening(current => ({ ...current, busy: new Set(current.busy).add(card.work_key), failed: { ...current.failed, [card.work_key]: "" } }));
    try {
      const id = await resolveWork(card.work_key);
      navigate(`/book/${id}`, { state: { browseFrom: location.pathname + location.search, book: bookSummary({ ...card, id }) } });
    } catch (error) {
      const unlistable = error.status === 422 && (error.detail?.code || error.detail) === "not_listable";
      // Too many at once, a busy server, or a signed-out refusal: all the same quiet line. A search never sends anyone to sign in.
      const later = [401, 429, 503].includes(error.status);
      setOpening(current => {
        const busy = new Set(current.busy); busy.delete(card.work_key);
        const gone = new Set(current.gone); if (unlistable) gone.add(card.work_key);
        return { busy, gone, failed: { ...current.failed, [card.work_key]: unlistable ? "" : later ? "Try again in a moment." : "Couldn’t open that book. Try again." } };
      });
      if (unlistable) reader.announce("That book isn’t available.");
    }
  }
  const visible = shown.filter(card => !card.work_key || !opening.gone.has(card.work_key));
  const gridFrom = location.pathname + location.search;
  useShelfState(visible.filter(card => !card.work_key).map(card => card.id));

  // Every change to the address starts again at page one, and a list always has its heading on screen.
  function update(mutator, scroll = true) {
    const next = new URLSearchParams(params); next.delete("page"); mutator(next); setParams(next);
    if (scroll) document.getElementById("bv-main-title")?.scrollIntoView({ block: "start" });
  }
  const setRange = (next, min, max) => { next.delete("min_pages"); next.delete("max_pages"); if (min != null) next.set("min_pages", String(min)); if (max != null) next.set("max_pages", String(max)); };
  const lengthOn = option => browse.minPages === option[2] && browse.maxPages === option[3];
  const publishedOn = option => (option[2].year_from != null ? browse.yearFrom === option[2].year_from && browse.yearTo == null : browse.yearTo === option[2].year_to && browse.yearFrom == null);
  const setPublished = (next, range) => { next.delete("year_from"); next.delete("year_to"); Object.entries(range || {}).forEach(([name, value]) => next.set(name, String(value))); };
  const chips = [
    ...(tags.length > 1 ? tags.map(key => [`tag:${key}`, labelFor(key) || key, next => { const left = next.getAll("tag").filter(item => item !== key); next.delete("tag"); left.forEach(item => next.append("tag", item)); if (left.length < 2) next.delete("tags_match"); }]) : []),
    ...(author ? [["author", author, next => next.delete("author")]] : []),
    ...LENGTHS.filter(lengthOn).map(option => [`length:${option[0]}`, option[1], next => setRange(next, null, null)]),
    ...publishedOptions().filter(publishedOn).map(option => [`published:${option[0]}`, option[1], next => setPublished(next, null)]),
    ...(browse.hideSaved ? [["hide", "Hide books in My Books", next => next.delete("exclude_saved")]] : []),
  ];
  // The badge counts what narrows the list (not the sort, as on My Books).
  const filterCount = chips.filter(chip => !chip[0].startsWith("tag:")).length + Number(narrowed && !chips.length);
  const clearFilters = next => { if (next.getAll("tag").length > 1) { next.delete("tag"); next.delete("tags_match"); } ["author", "min_pages", "max_pages", "year_from", "year_to", "exclude_saved", "sort", "for_me"].forEach(name => next.delete(name)); if (!next.getAll("tag").length && !next.get("book") && !next.get("q")) next.delete("view"); };
  function applySearch(event) {
    event.preventDefault();
    update(next => { next.delete("book"); next.delete("q"); next.delete("sort"); next.delete("for_me"); if (draft.trim()) next.set("book", draft.trim()); else if (!next.getAll("tag").length) next.delete("view"); });
  }
  function pickSort(value) {
    update(next => { next.delete("sort"); next.delete("for_me"); if (value !== browse.defaultSort && value !== "best") { if (value === "for_you") next.set("for_me", "1"); else next.set("sort", value); } }, false);
  }
  const pickTab = key => update(next => { next.delete("tag"); next.delete("tags_match"); if (key !== "all") next.append("tag", key); if (key === "all" && !narrowed && !searching && browse.sort === browse.defaultSort) next.delete("view"); });
  function applyGenres(keys) {
    setGenreSheet(false);
    update(next => { next.delete("tag"); next.delete("tags_match"); keys.forEach(key => next.append("tag", key)); if (keys.length > 1) next.set("tags_match", "any"); else if (!keys.length && !narrowed && !browse.searching && browse.sort === browse.defaultSort) next.delete("view"); }, false);
    setTimeout(() => moreButton.current?.focus(), 0);
  }
  function movePage(number) {
    if (number < 1 || number > pages) return;
    const next = new URLSearchParams(params); next.set("page", String(number)); setParams(next);
    document.getElementById("bv-results-heading")?.focus({ preventScroll: true });
    document.getElementById("bv-results-heading")?.scrollIntoView({ block: "start" });
  }
  // The row is All plus the reader's own top genres (the most popular ones for guests), both from /discover; a chosen genre that is not among
  // them still shows, selected. Without /discover's answer yet (a grid opened from an address) the first few of the genre list stand in.
  const own = (guestAnswer ? [] : shelfRequest.data?.genres || []).filter(genre => genre?.key && genre.label);
  const row = (own.length ? own : (genres || []).slice(0, 5)).slice(0, 5);
  const extra = tags.length === 1 && !row.some(genre => genre.key === tags[0]) && labelFor(tags[0]) ? [{ key: tags[0], label: labelFor(tags[0]) }] : [];
  const tabs = [{ id: "all", label: "All" }, ...[...row, ...extra].map(genre => ({ id: genre.key, label: genre.label }))];
  const tab = tags.length === 1 ? tags[0] : tags.length > 1 ? "" : "all";
  const clearAll = () => update(clearFilters, false);
  // A genre far along the row on a phone is scrolled into view (sideways only, so the page does not move).
  useEffect(() => { document.querySelector(".bv-discover [role=tab][aria-selected=true]")?.scrollIntoView({ inline: "center", block: "nearest" }); }, [tab, tabs.length]);
  const heading = typed ? "Search results" : tags.length && tags.every(slug => labelFor(slug)) ? tags.map(labelFor).join(" + ") : "Books to explore";
  const loadingGrid = grid ? request.loading : shelfRequest.loading || guestAnswer;
  const loadError = grid ? request.error : shelfRequest.error;
  const retry = grid ? request.retry : shelfRequest.retry;
  const countText = total != null && !(grid && (request.loading || request.error)) && !(merging && (morePending || checkingSearch || incompleteSearch)) ? books(total) : null;
  const hasShelves = Boolean(!guestAnswer && shelfRequest.data?.shelves?.some(shelf => shelf.items?.length && shelfHeading(shelf)));

  return <div className="bv-mybooks bv-discover">
    <div className="bv-mybooks-band"><div className="bv-container">
      <div className="bv-mybooks-title"><h1 id="bv-main-title" tabIndex={-1}>Discover</h1></div>
      <Tabs tone="band" label="Genres" tabs={tabs} value={tab} onChange={pickTab} after={genres?.length > 0 ? <Button kind="secondary" size="compact" className="bv-genre-more" ref={moreButton} onClick={() => setGenreSheet(true)} aria-haspopup="dialog"><Plus aria-hidden="true" />More genres</Button> : null} />
    </div></div>
    <div className="bv-container bv-mybooks-body">
      <div className="bv-mybooks-find">
        <form className="bv-search-form bv-discover-search" onSubmit={applySearch} role="search" aria-label="Search books">
          <label className="bv-sr-only" htmlFor="bv-search-query">Search books by title or author</label>
          <SearchSuggest value={draft} onChange={setDraft} onSeeAll={() => applySearch({ preventDefault() {} })} inputProps={{ id: "bv-search-query", type: "search", placeholder: "Search books by title or author", enterKeyHint: "search" }}>
            <Search aria-hidden="true" />
          </SearchSuggest>
        </form>
        <div className="bv-mybooks-controls">
          {countText ? <p className="bv-mybooks-count" role="status">{countText}</p> : <span />}
          <div className="bv-mybooks-tools">
            <Button kind="secondary" size="compact" onClick={() => setSheet(true)} aria-haspopup="dialog"><SlidersHorizontal aria-hidden="true" />Sort and filters{filterCount > 0 && <><span className="bv-mybooks-badge" aria-hidden="true">{filterCount}</span><span className="bv-sr-only">{` (${filterCount} active)`}</span></>}</Button>
          </div>
        </div>
      </div>
      {grid && (chips.length > 0 || narrowed) && <div className="bv-mybooks-chips"><ChipRow label="Active filters">
        {chips.map(([id, text, remove]) => <Chip key={id} aria-pressed={undefined} aria-label={`Remove ${text}`} onClick={() => update(remove, false)}>{text}<X aria-hidden="true" /></Chip>)}
        <Button kind="text" size="compact" onClick={clearAll}>Clear all</Button>
      </ChipRow></div>}
      <div className="bv-mybooks-results">
        {!loadingGrid && !loadError && (grid ? visible.length > 0 : hasShelves) && <p id={MARK_NOTE_ID} className="bv-sr-only">{MARK_NOTE}</p>}
        {grid && <h2 className="bv-sr-only" id="bv-results-heading" tabIndex={-1}>{heading}</h2>}
        {loadingGrid ? <Loading covers={phone ? 2 : 6} /> : loadError
          ? <Empty error title="The books couldn’t load." onRetry={retry}>{errorText(loadError, "Please try again. Your search and filters are still here.")}</Empty>
          : !grid ? (hasShelves ? <Shelves data={shelfRequest.data} from={gridFrom} onSeeAll={shelf => navigate(`/browse?${seeAllSearch(shelf.query)}`)} /> : <Empty title="No books found.">Try a shorter title, search by author, or remove a genre filter.</Empty>)
          : visible.length ? <>
            <ul ref={gridNode} className="bv-mybooks-grid">{visible.map((card, index) => card.work_key
              ? <li key={`work:${card.work_key}`}><WorkCard book={card} priority={index < 5} busy={opening.busy.has(card.work_key)} error={opening.failed[card.work_key]} onOpen={openWork} /></li>
              : <Tile key={card.id} book={card} noteId={MARK_NOTE_ID} priority={index < 5} from={gridFrom} />)}</ul>
            {(!merging || pages > 1) && <div className="bv-pagination">{!merging && <span>Showing {((page - 1) * size + 1).toLocaleString()}–{Math.min(page * size, total).toLocaleString()}{(typed || author || tags.length) ? ` of ${total.toLocaleString()}` : ""}</span>}
              {pages > 1 && <nav aria-label="Results pages"><Button kind="secondary" disabled={page <= 1} onClick={() => movePage(page - 1)}><ArrowLeft aria-hidden="true" /><span>Previous</span></Button><span aria-current="page">Page {page} of {pages.toLocaleString()}</span><Button kind="secondary" disabled={page >= pages} onClick={() => movePage(page + 1)}><span>Next</span><ArrowRight aria-hidden="true" /></Button></nav>}
            </div>}
          </> : page > 1 && total > 0 ? <Empty title="You’ve reached the end of these results." action={<Button kind="secondary" onClick={() => movePage(1)}>Back to the first page</Button>}>Your filters may have changed. Start again at page one.</Empty>
            : checkingSearch ? <p role="status" className="bv-help">Finishing your search…</p> : morePending ? <p role="status" className="bv-help">Searching…</p> : incompleteSearch ? <p role="status" className="bv-help">Additional books couldn’t be checked. Retry loading your library above or adjust your search.</p>
            : <Empty title="No books found." action={<><Button kind="secondary" onClick={() => { setDraft(""); setParams({}); }}>Clear search & filters</Button><Button kind="text" onClick={() => setSheet(true)}>Adjust filters</Button></>}>Try a shorter title, search by author, or remove a genre filter.{canAddMissing && <p>Not in the catalogue? <ManualBookLink title={book} author={author}>Add it to your library yourself</ManualBookLink></p>}{!auth.isAuthenticated && Boolean(typed.trim() || author.trim()) && <GuestNoResults search={params.toString()} />}</Empty>}
        {merging && visible.length > 0 && canAddMissing && <p className="bv-help">Still missing your book? <ManualBookLink title={book || query} author={author}>Add a book</ManualBookLink></p>}
      </div>
      {!auth.isAuthenticated && !auth.isLoading && <p className="bv-discover-switch"><TextLink to="/switch">{SWITCH_DISCOVER}</TextLink></p>}
    </div>
    <GenresSheet open={genreSheet} onClose={() => { setGenreSheet(false); setTimeout(() => moreButton.current?.focus(), 0); }} genres={genres || []} own={own} chosen={tags} onApply={applyGenres} />
    <Sheet open={sheet} onClose={() => setSheet(false)} title="Sort and filters" bare>
      <DiscoverFilters browse={browse} signedIn={auth.isAuthenticated} onSort={pickSort}
        onLength={option => update(next => setRange(next, lengthOn(option) ? null : option[2], lengthOn(option) ? null : option[3]), false)}
        onPublished={option => update(next => setPublished(next, publishedOn(option) ? null : option[2]), false)}
        onHideSaved={() => update(next => { if (browse.hideSaved) next.delete("exclude_saved"); else next.set("exclude_saved", "true"); }, false)} />
      <div className="bvb-sheet-actions"><Button kind="primary" onClick={() => setSheet(false)}>{`Show ${books(grid ? request.data?.total ?? 0 : total ?? 0)}`}</Button>
        <Button kind="text" disabled={!(narrowed || browse.sort !== browse.defaultSort)} onClick={clearAll}>Clear all</Button></div>
    </Sheet>
  </div>;
}
