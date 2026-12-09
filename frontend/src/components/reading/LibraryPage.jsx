import { OnLoanView } from "../lending/OnLoanShelf.jsx";
import { SWITCH_MY_BOOKS } from "../ui-v2/findabilityCopy.js";
import { useOpenLoans } from "../lending/useOpenLoans.js";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { BookOpen, Download, LayoutGrid, List, Plus, SlidersHorizontal, X } from "lucide-react";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { getReadingHome } from "../../api/reading.js";
import { homeKeys } from "../../api/earlyStart.js";
import { useRequest } from "../ui-v2/data.js";
import { useGenres } from "../ui-v2/useGenres.js";
import { Button, ButtonLink, Chip, ChipRow, Empty, ListRows, Loading, Menu, Sheet, Tabs, TextField, useIsPhone } from "../blocks/index.js";
import { LibraryCard, LibraryRow } from "./library/LibraryEntries.jsx";
import { LETTERS, entryLetter, letterId } from "./library/libraryIndex.js";
import { useLibraryNavigation } from "./libraryNavigationState.js";
import LibraryFilters, { AuthorFinder } from "./library/LibraryFilters.jsx";
import useScanMenuItem from "./scan/ScanEntry.jsx";
import { FILTER_GROUPS, MAX_RESTORE, PAGE_SIZE, activeFilterCount, clearFilters, defaultLibraryState, libraryKey, loadLibraryPage, readLibraryState, writeLibraryState } from "./library/libraryQuery.js";
import "../../styles/ui-v2/library.css";

const VIEW_KEY = "bookvane-library-view";
const readView = () => { try { return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "covers"; } catch { return "covers"; } };
const books = count => `${count} ${count === 1 ? "book" : "books"}`;
const LENGTH_FALLBACK = { short: "Short", medium: "Medium", long: "Long" };
// An empty shelf, picked on its own, says what the shelf is for and offers one way on. Filters keep the plain "no match" line.
const SHELF_EMPTY = {
  reading: ["Nothing on the go.", "When you start a book, it shows up here."],
  want: ["Nothing on your Want to read shelf.", "Save books you’d like to read next, and they’ll wait for you here."],
  finished: ["No finished books yet.", "Books you finish are kept here, with the date you finished them."],
  paused: ["No paused books.", "A book you set aside for now is kept here."],
  dnf: ["No stopped books.", "A book you decide not to finish is kept here."],
};
const SHELF_TABS = [["all", "All"], ["reading", "Reading"], ["want", "Want to read"], ["owned", "Owned"], ["finished", "Finished"], ["paused", "Paused"], ["dnf", "Stopped"]];
const SEARCH_DELAY = 300;

// How far along a reading book is, from Home's list of current reads (the library list itself carries no progress).
const percentOf = ({ entry, attempt }) => {
  if (attempt?.progress_value == null) return null;
  const total = attempt.progress_unit === "percent" ? 100 : attempt.total_pages || entry?.book?.page_count;
  return total ? Math.max(0, Math.min(100, Math.round((attempt.progress_value / total) * 100))) : null;
};

export default function LibraryPage() {
  const auth = useAuth();
  const library = useUserBooks();
  const genres = useGenres();
  const phone = useIsPhone();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigation = useLibraryNavigation();
  const loans = useOpenLoans(library.readingActions && !library.readOnly, `${auth.sessionGeneration}:${library.revision}`);
  const scanItem = useScanMenuItem();
  const paramsText = params.toString();
  // A new object only when the URL changes, so effects that depend on the state don't fire on every render.
  const state = useMemo(() => readLibraryState(new URLSearchParams(paramsText)), [paramsText]);
  const [reload, setReload] = useState(0);
  const [picked, setPicked] = useState({});
  const [sheet, setSheet] = useState(false), [finder, setFinder] = useState(false);
  // The search field narrows the shelf as you type: the address follows after a short pause, replacing the entry so Back isn't a stack of letters.
  const [draft, setDraft] = useState(state.q);
  const [seenQuery, setSeenQuery] = useState(state.q);
  const [written, setWritten] = useState(state.q);
  if (seenQuery !== state.q) { setSeenQuery(state.q); if (state.q !== written) { setDraft(state.q); setWritten(state.q); } }
  useEffect(() => {
    const next = draft.trim();
    if (next === state.q) return undefined;
    const timer = setTimeout(() => { setWritten(next); setParams(writeLibraryState({ ...state, q: next }), { replace: true }); }, SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [draft, state, setParams]);
  const [view, setView] = useState(readView);
  const changeView = next => { setView(next); try { localStorage.setItem(VIEW_KEY, next); } catch { /* the choice just isn't remembered on this device */ } };
  const { rememberEntries } = library;
  // Coming back from a book, the view reloads as far as the reader had got with paging (state left in history), then scrolls there.
  const navigate = useNavigate();
  const [restore] = useState(() => {
    const loaded = Number(location.state?.libraryLoaded);
    return Number.isInteger(loaded) && loaded > PAGE_SIZE ? { loaded: Math.min(loaded, MAX_RESTORE), scroll: Number(location.state?.libraryScroll) || 0 } : null;
  });
  const restoring = restore && !reload ? restore.loaded : PAGE_SIZE;
  const key = `${libraryKey(auth.sessionGeneration, state, library.revision)}${reload ? `:r${reload}` : ""}${restoring !== PAGE_SIZE ? `:n${restoring}` : ""}`;
  const request = useRequest(() => loadLibraryPage(state, "", restoring), key);
  const scrolled = useRef(false);
  useLayoutEffect(() => {
    if (restore && request.data && !scrolled.current) { scrolled.current = true; window.scrollTo({ top: restore.scroll, left: 0, behavior: "instant" }); }
  }, [restore, request.data]);
  useEffect(() => { if (request.data) rememberEntries(request.data.items); }, [request.data, rememberEntries]);

  // The last answer stays on screen while the next one loads, so the panel and tabs don't blink away.
  const [held, setHeld] = useState(null);
  if (request.data && request.data !== held) setHeld(request.data);
  const page = request.data || held;
  const refreshing = request.loading && Boolean(held);
  // The Owned shelf is the Owned flag on its own; the flag with another shelf is a filter, shown as a chip.
  const ownedShelf = state.owned && state.shelf === "all";
  const filterCount = activeFilterCount(state);
  const narrowed = Boolean(state.q || state.label || filterCount || (state.owned && !ownedShelf));
  // The size of the whole library, for "N of M": one small unfiltered request, only while something narrows the list.
  const everything = useRequest(() => loadLibraryPage(defaultLibraryState(), "", 1), `library-size:${auth.sessionGeneration}:${library.revision}`, narrowed);
  const unfiltered = everything.data?.counts?.all ?? null;
  const homeKey = homeKeys(`${auth.sessionGeneration}:${library.revision}`).home;
  const home = useRequest(getReadingHome, homeKey, Boolean(library.readingActions));
  const progress = useMemo(() => new Map((home.data?.current_reads || []).map(read => [read.entry?.id, percentOf(read)])), [home.data]);

  // More pages append to the first one and are dropped whenever the first page changes.
  const [more, setMore] = useState({ base: null, items: [], next: null, loading: false, failed: false });
  const current = more.base === page ? more : { base: page, items: [], next: page?.next_cursor ?? null, loading: false, failed: false };
  async function showMore() {
    const base = page;
    setMore({ ...current, loading: true, failed: false });
    try {
      const next = await loadLibraryPage(state, current.next);
      rememberEntries(next.items);
      setMore(latest => latest.base === base ? { base, items: [...current.items, ...next.items], next: next.next_cursor, loading: false, failed: false } : latest);
    } catch (error) {
      // A cursor the server no longer accepts: start the list again from the first page.
      if (error.status === 422 && error.detail?.code === "invalid_cursor") { setMore({ base: null, items: [], next: null, loading: false, failed: false }); setReload(value => value + 1); }
      else setMore({ ...current, loading: false, failed: true });
    }
  }
  // Paging loads as you scroll: the end of the list asks for the next page a little before it comes into view.
  const end = useRef(null), loadMore = useEffectEvent(showMore);
  useEffect(() => {
    const node = end.current;
    if (!node || !current.next || current.loading || current.failed || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) loadMore(); }, { rootMargin: "400px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [current.next, current.loading, current.failed, current.items.length]);

  // The A–Z index: a tap on a letter loads more pages until that letter's group is on the page, then moves there.
  const jumpTo = useRef(null), [jumpTick, setJumpTick] = useState(0);
  useEffect(() => {
    const letter = jumpTo.current;
    if (!letter) return;
    const node = document.getElementById(letterId(letter));
    if (node) { jumpTo.current = null; node.scrollIntoView({ block: "start", behavior: "instant" }); node.focus({ preventScroll: true }); }
    else if (current.loading) return;
    else if (current.next && !current.failed) showMore();
    else jumpTo.current = null;
    // showMore closes over the latest pages; this re-runs as each page arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTick, current.next, current.loading, current.failed, current.items.length]);
  function rememberView() {
    const loaded = items.length > PAGE_SIZE ? items.length : 0, scroll = Math.round(window.scrollY);
    navigation.remember(location.key, { href: location.pathname + location.search, previous: location.state?.libraryPrevious, loaded, scroll });
    // Browser Back returns to this entry, so it carries how far the reader had got.
    if (loaded) navigate(location.pathname + location.search, { replace: true, state: { ...location.state, libraryLoaded: loaded, libraryScroll: scroll } });
  }
  const apply = next => setParams(writeLibraryState(next));
  // A genre is named from the app's one genre list (by what the facet calls it, else by its id), or not at all: never by a key.
  const genreName = value => genres.labelOf(page?.facets?.subject?.find(item => String(item.value) === value)?.label)
    ?? (genres.genres || []).find(genre => String(genres.idFor(genre.key)) === value)?.label ?? null;
  const labelFor = (group, value) => group === "subject" ? genreName(value) : picked[`${group}:${value}`]
    ?? page?.facets?.[group]?.find(item => String(item.value) === value)?.label
    ?? (group === "length" ? LENGTH_FALLBACK[value] : value);
  function toggle(group, value, label) {
    if (label && group !== "subject") setPicked(known => ({ ...known, [`${group}:${value}`]: label }));
    apply({ ...state, [group]: state[group].includes(value) ? state[group].filter(item => item !== value) : [...state[group], value] });
  }

  // The shelf tabs on the band. Owned is a shelf of its own; Stopped appears once there is one (or while it is chosen); On loan is a permanent shelf.
  const counts = page?.counts;
  const canLend = library.readingActions && !library.readOnly;
  const tabs = SHELF_TABS.filter(([id]) => library.readingActions || ["all", "want", "owned"].includes(id)).filter(([id]) => id !== "dnf" || counts?.dnf > 0 || state.shelf === "dnf")
    .map(([id, label]) => ({ id, label, count: counts ? String(counts[id] ?? 0) : "…" }));
  if (canLend) tabs.push({ id: "loan", label: "On loan", count: loans.ready ? String(loans.loans.length) : "…" });
  const tab = state.onLoan ? "loan" : ownedShelf ? "owned" : state.shelf;
  const pickTab = id => apply(id === "loan" ? { ...state, onLoan: true } : id === "owned" ? { ...state, shelf: "all", owned: true, onLoan: false } : { ...state, shelf: id, owned: false, onLoan: false });

  const total = page?.total ?? 0;
  const items = page ? [...page.items, ...current.items] : [];
  // In the list, books sit under their letter when sorted by title or author (consecutive runs, so the order never changes).
  const groups = view === "list" && page?.index ? items.reduce((out, entry) => {
    const letter = entryLetter(entry, state.sort);
    if (out.at(-1)?.letter === letter) out.at(-1).items.push(entry); else out.push({ letter, items: [entry] });
    return out;
  }, []) : [{ letter: null, items }];
  // After a chip comes off, focus goes to the next chip, or to the results heading when none are left; never to the page.
  const chipsNode = useRef(null), resultsHeading = useRef(null), focusChip = useRef(null);
  useEffect(() => {
    const index = focusChip.current;
    if (index == null) return;
    focusChip.current = null;
    const chipButtons = chipsNode.current?.querySelectorAll(".bvb-chip");
    if (chipButtons?.length) chipButtons[Math.min(index, chipButtons.length - 1)].focus();
    else resultsHeading.current?.focus({ preventScroll: true });
  }, [paramsText]);
  // What narrows the list shows as small chips under the controls: each one comes off with its ×. The search words are in the field itself.
  const chips = [
    state.owned && !ownedShelf && ["owned", "Owned", () => apply({ ...state, owned: false })],
    ...FILTER_GROUPS.flatMap(group => state[group].map(value => [`${group}:${value}`, labelFor(group, value), () => toggle(group, value)])).filter(chip => chip[1]),
    state.label && ["label", `Import: ${state.label}`, () => apply({ ...state, label: "" })],
  ].filter(Boolean);
  const clearAll = () => { focusChip.current = -1; apply({ ...clearFilters(state), owned: ownedShelf }); setDraft(""); };
  const clearFilterSheet = () => apply({ ...state, subject: [], author: [], length: [], label: "", owned: ownedShelf });
  const filtersOn = filterCount > 0 || Boolean(state.label) || (state.owned && !ownedShelf);
  const showCount = `Show ${books(total)}`;
  const menuItems = [...(canLend ? [scanItem] : []), ...(library.libraryImport && !library.readOnly ? [{ id: "import", label: "Import from Goodreads or StoryGraph", detail: "Bring your shelves, reading dates and notes", icon: Download, to: "/my-books/import" }] : [])];
  const cardProps = { readingActions: library.readingActions, navigationState: { libraryReturn: location.key }, onOpen: rememberView };

  return <div className="bv-mybooks">
    <div className="bv-mybooks-band"><div className="bv-container">
      <div className="bv-mybooks-title"><h1>My Books</h1>
        <div className="bv-mybooks-actions">
          {canLend && <ButtonLink kind="primary" size={phone ? "compact" : "default"} onBand to="/my-books/private"><Plus aria-hidden="true" />Add a book</ButtonLink>}
          {menuItems.length > 0 && <Menu label="Options for My Books" title="My Books" items={menuItems} onBand />}
        </div>
      </div>
      <Tabs tone="band" label="Shelf" tabs={tabs} value={tab} onChange={pickTab} />
    </div></div>
    <div className="bv-container bv-mybooks-body">
      {!state.onLoan && <div className="bv-mybooks-find">
        <form role="search" aria-label="Search your library" onSubmit={event => { event.preventDefault(); const next = draft.trim(); setWritten(next); setParams(writeLibraryState({ ...state, q: next }), { replace: true }); }}>
          <TextField label="Search your library" labelHidden type="search" enterKeyHint="search" value={draft} maxLength={200} placeholder="Search your books by title or author" onChange={event => setDraft(event.target.value)} />
        </form>
        <div className="bv-mybooks-controls">
          {page ? <p className="bv-mybooks-count" role="status">{narrowed && unfiltered != null && unfiltered >= total ? `${total} of ${books(unfiltered)}` : books(total)}</p> : <span />}
          <div className="bv-mybooks-tools">
            <Button kind="secondary" size="compact" onClick={() => setSheet(true)}><SlidersHorizontal aria-hidden="true" />Sort and filters{filterCount > 0 && <><span className="bv-mybooks-badge" aria-hidden="true">{filterCount}</span><span className="bv-sr-only">{` (${filterCount} active)`}</span></>}</Button>
            <div className="bv-mybooks-view" role="group" aria-label="View">
              {[["covers", "Covers", LayoutGrid], ["list", "List", List]].map(([id, label, Icon]) => <Button key={id} kind="icon" size="compact" clear aria-label={label} aria-pressed={view === id} onClick={() => changeView(id)}><Icon aria-hidden="true" /></Button>)}
            </div>
          </div>
        </div>
      </div>}
      {!state.onLoan && ["reading", "paused", "finished", "dnf"].includes(state.shelf) && <p className="bv-mybooks-help">Earlier readings are kept in each book’s Reading history.</p>}
      {!state.onLoan && chips.length > 0 && <div ref={chipsNode} className="bv-mybooks-chips"><ChipRow label="Active filters">
        {chips.map(([id, text, remove], index) => <Chip key={id} aria-pressed={undefined} aria-label={`Remove ${text}`} onClick={() => { focusChip.current = index; remove(); }}>{text}<X aria-hidden="true" /></Chip>)}
      </ChipRow></div>}
      {library.readOnly && <p className="bv-mybooks-help" role="status">Your library is available to read. Changes are temporarily paused.</p>}
      <div className="bv-mybooks-results" aria-busy={refreshing}>
        <h2 className="bv-sr-only" tabIndex={-1} ref={resultsHeading}>Your books</h2>
        {state.onLoan ? <OnLoanView loans={loans.loans} ready={loans.ready} onChanged={loans.reload} />
          : !page && request.loading ? <Loading covers={phone ? 2 : 6} />
          : !page ? <Empty error icon={BookOpen} title="Your library couldn’t load." onRetry={request.retry}>Your saved books haven’t changed.</Empty>
          : items.length ? <>
            {view === "list" ? <div className="bv-mybooks-listwrap">
              {page.index && <nav className="bv-mybooks-az" aria-label="Jump to a letter">{LETTERS.map(letter => {
                const count = page.index[letter] ?? 0;
                return <button key={letter} type="button" disabled={!count} aria-label={count ? `Jump to ${letter === "#" ? "other" : letter}, ${books(count)}` : `${letter === "#" ? "Other" : letter}, no books`}
                  onClick={() => { jumpTo.current = letter; setJumpTick(tick => tick + 1); }}>{letter}</button>;
              })}</nav>}
              <div className="bv-mybooks-list">{groups.map((group, groupIndex) => <section key={groupIndex} className="bv-mybooks-letter" aria-label={group.letter ? `${group.letter === "#" ? "Other" : group.letter}` : undefined}>
                {group.letter && <h3 className="bv-mybooks-letterhead" tabIndex={-1} {...(groups.findIndex(other => other.letter === group.letter) === groupIndex ? { id: letterId(group.letter) } : {})}>{group.letter === "#" ? "Other" : group.letter}</h3>}
                <ListRows>{group.items.map(entry => <LibraryRow key={entry.id} entry={entry} percent={progress.get(entry.id)} {...cardProps} />)}</ListRows></section>)}</div>
            </div> : <ul className="bv-mybooks-grid">{items.map((entry, index) => <li key={entry.id}><LibraryCard entry={entry} percent={progress.get(entry.id)} priority={index < 5} {...cardProps} /></li>)}</ul>}
            <div className="bv-mybooks-end" ref={end}>
              {current.failed && <><p className="bv-mybooks-error" role="alert">More books couldn’t load. Try again.</p><Button kind="secondary" onClick={showMore}>Show more</Button></>}
              <p className="bv-mybooks-showing" role="status">Showing {items.length} of {total}</p>
            </div>
          </> : !narrowed && SHELF_EMPTY[state.shelf] ? <Empty icon={BookOpen} title={SHELF_EMPTY[state.shelf][0]}
              action={state.shelf === "want" ? <ButtonLink kind="secondary" to="/browse">Discover books</ButtonLink> : <Button kind="secondary" onClick={() => apply({ ...state, shelf: "all" })}>Show all books</Button>}>{SHELF_EMPTY[state.shelf][1]}</Empty>
            : narrowed || state.shelf !== "all"
            ? <Empty icon={BookOpen} title="No books match these filters" action={narrowed ? <Button kind="secondary" onClick={clearAll}>Clear all</Button> : <Button kind="secondary" onClick={() => apply({ ...state, shelf: "all" })}>Show all books</Button>} />
            : <Empty icon={BookOpen} title="No books here yet." action={<ButtonLink kind="secondary" to="/browse">Discover books</ButtonLink>}>Mark a book Want to read or Owned to keep it here.</Empty>}
      </div>
      {canLend && <p className="bv-mybooks-switch"><ButtonLink kind="text" to="/switch">{SWITCH_MY_BOOKS}</ButtonLink></p>}
    </div>
    <Sheet open={sheet} onClose={() => setSheet(false)} title="Sort and filters" bare>
      <LibraryFilters facets={page?.facets} state={state} labelFor={labelFor} onToggle={toggle} onSort={sort => apply({ ...state, sort })} onAuthors={() => setFinder(true)} />
      <div className="bvb-sheet-actions"><Button kind="primary" onClick={() => setSheet(false)}>{showCount}</Button><Button kind="text" disabled={!filtersOn} onClick={clearFilterSheet}>Clear all</Button></div>
    </Sheet>
    <Sheet open={finder} onClose={() => setFinder(false)} title="Author" bare>
      <AuthorFinder facets={page?.facets} state={state} labelFor={labelFor} onToggle={toggle} />
      <div className="bvb-sheet-actions"><Button kind="primary" onClick={() => setFinder(false)}>{showCount}</Button></div>
    </Sheet>
  </div>;
}
