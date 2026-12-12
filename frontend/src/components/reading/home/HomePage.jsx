import { OnLoanHome } from "../../lending/OnLoan.jsx";
import { useOpenLoans } from "../../lending/useOpenLoans.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../../hooks/UserBooksContext.jsx";
import { getUpNext } from "../../../api/home.js";
import { homeKeys, loadHomeShelf } from "../../../api/earlyStart.js";
import { getReadingHome } from "../../../api/reading.js";
import { getStats } from "../../../api/profile.js";
import { useRequest } from "../../ui-v2/data.js";
import { useProfile } from "../../profile/profileState.js";
import { BookCard, Button, ButtonLink, Empty, Loading, Sheet } from "../../blocks/index.js";
import { useArrival } from "./useArrival.js";
import FirstRunHome from "../FirstRunHome.jsx";
import { SlowReadingNotice } from "../ReadingCards.jsx";
import ProgressBox from "../ProgressBox.jsx";
import HomeBand from "./HomeBand.jsx";
import UpNext from "./UpNext.jsx";
import WithClub, { clubWithBook, useAfterIdle, useMyClubs } from "../../clubs/WithClub.jsx";
import { clubReadTo, greetingFor, MAX_PINS, SHELF_SHOWN, progressOf, shortDate, suggestions, useNarrow } from "./homeLogic.js";
import AuthorLinks from "../../ui-v2/AuthorLinks.jsx";
import ThumbsPrompt from "../ThumbsPrompt.jsx";
import "../../../styles/ui-v2/home.css";

const books = count => `${count} ${count === 1 ? "book" : "books"}`;
const entryBook = entry => entry.book || { title: entry.private_title, cover_image_url: entry.private_catalogue?.cover_image_url, authors: entry.private_author ? [{ name: entry.private_author }] : [] };

// "Update progress" opens this sheet with the book's progress box in it. It closes on a save, except when the save reached the last page:
// then it stays for "Finished the book?". Yes, finished closes it and the card becomes "How was it?"; Not yet closes it.
function ProgressSheet({ read, title, readOnly, onClose, onSaved, onFinished }) {
  const body = useRef(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => body.current?.querySelector("input")?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return <Sheet open onClose={onClose} title={title} bare><div ref={body}>
    <ProgressBox sheet entry={read.entry} attempt={read.attempt} title={title} readOnly={readOnly} onCancel={onClose}
      onSaved={(result, info) => { onSaved(result); if (!info?.finishing) onClose(); }}
      onFinished={result => { onClose(); onFinished(result); }} onNotYet={onClose} />
  </div></Sheet>;
}

// One book being read: a wide card with the fore-edge (and the club's mark when a club reads it), the page line and one button.
function ReadingCard({ read, onSaved, onFinished, readOnly, clubs, first }) {
  const { entry, attempt } = read, book = entryBook(entry), progress = progressOf(attempt);
  const percent = progress && (progress.max ? Math.min(100, Math.round(100 * progress.value / progress.max)) : progress.percent ? progress.value : null);
  const started = shortDate(attempt.started_on);
  const [open, setOpen] = useState(false);
  const club = clubWithBook(clubs, entry.book_id ?? book.id), where = progress && (progress.percent ? progress.label : `p. ${progress.value}${progress.max ? ` of ${progress.max}` : ""}`);
  const meta = [where, started && `started ${started}`].filter(Boolean).join(" · ");
  return <>
    <BookCard kind="wide" priority={first} book={book} to={`/my-books/${entry.id}`} state={{ entry }} authors={<AuthorLinks authors={book.authors || []} />}
      note={club ? <WithClub club={club} /> : undefined}
      progress={{ value: percent ?? 0, label: `Reading progress for ${book.title}`, readTo: club ? clubReadTo(club, progress?.max) ?? undefined : undefined }}
      meta={meta || undefined}
      action={readOnly ? undefined : <Button kind="secondary" size="compact" aria-label={`Update progress for ${book.title}`} onClick={() => setOpen(true)}>Update progress</Button>} />
    {open && <ProgressSheet read={read} title={book.title} readOnly={readOnly} onClose={() => setOpen(false)} onSaved={onSaved} onFinished={onFinished} />}
  </>;
}

// Where a book finished from Home's sheet stood in Reading now: the same cover and title, with "How was it?" in place of the progress.
// It stays there until the prompt is answered or skipped, even after the library has refreshed and the server no longer lists the book.
function FinishedCard({ finished, readOnly, onSaved }) {
  const { entry, attempt } = finished, book = entryBook(entry);
  const [done, setDone] = useState(false), card = useRef(null);
  // Finishing a book from the sheet leaves focus here, on the "How was it?" card.
  useEffect(() => { card.current?.focus({ preventScroll: true }); }, []);
  if (done) return null;
  return <div className="bv-home-finished" ref={card} tabIndex={-1}>
    <BookCard kind="wide" priority book={book} to={`/my-books/${entry.id}`} state={{ entry }} authors={<AuthorLinks authors={book.authors || []} />}
      action={readOnly ? undefined : <ThumbsPrompt entry={entry} attempt={attempt} onSaved={onSaved} onSkipped={() => setDone(true)} />} />
  </div>;
}

export default function ReadingHomePage() {
  const auth = useAuth(), library = useUserBooks(), { profile } = useProfile() || {};
  // Loans are asked for with the first wave (with /me/home), not after the reading capabilities: the On loan section then arrives with the page.
  const loans = useOpenLoans(auth.isAuthenticated, `${auth.sessionGeneration}:${library.revision}`);
  // Books lent out right now: not suggested in Up next, and a pinned one loses its Start reading button.
  const lent = useMemo(() => new Set(loans.loans.filter(loan => loan.direction === "lent").map(loan => loan.entry_id)), [loans.loans]);
  const key = `${auth.sessionGeneration}:${library.revision}`;
  const keys = homeKeys(key);
  const request = useRequest(getReadingHome, keys.home);
  const quiet = Boolean(request.data) && !request.data.current_reads.length && !request.data.reading_count && !request.data.paused_count;
  // One library request serves everything on Home, including the empty-library check. A failure leaves that block out instead of failing the page.
  const shelf = useRequest(() => loadHomeShelf().catch(() => null), keys.shelf, Boolean(request.data));
  const [firstRun, setFirstRun] = useState(false);
  if (!firstRun && quiet && shelf.data?.counts?.all === 0) setFirstRun(true);
  const ready = Boolean(request.data) && !firstRun;
  const stats = useRequest(() => getStats().catch(() => null), keys.stats, ready);
  const pinned = useRequest(() => getUpNext().catch(() => null), keys.pins, ready);
  const [override, setOverride] = useState({ key: "", pins: undefined, reads: {} });
  const current = override.key === key ? override : { key, pins: undefined, reads: {} };
  const [justFinished, setJustFinished] = useState([]), [dot, setDot] = useState(0), swipe = useRef(null);
  const narrow = useNarrow();
  // The clubs are only for the "With {club}" line, so they are asked for once Reading now has a book and the page has had its idle moment.
  const clubs = useMyClubs(useAfterIdle(Boolean(request.data?.current_reads?.length)));
  // The books the list chip is showing, which the shelf chips leave out. Memoised: a list rebuilt every render would keep redoing that work.
  const pinsNow = override.key === key && override.pins !== undefined ? override.pins : pinned.data, shelfItems = shelf.data?.items;
  const upNextIds = useMemo(() => (Array.isArray(pinsNow) && pinsNow.length ? [...pinsNow.slice(0, MAX_PINS), ...(shelfItems ? suggestions(shelfItems, undefined, lent).filter(card => !pinsNow.some(pin => String(pin.entry_id) === String(card.entry_id))) : [])].slice(0, Math.max(MAX_PINS, SHELF_SHOWN)) : shelfItems ? suggestions(shelfItems, undefined, lent) : []).map(card => card.entry_id), [pinsNow, shelfItems, lent]);
  // Up next arrives once the shelf is here; a fade only if it wasn't there on the first draw.
  const arrive = useArrival(ready && !shelf.loading);
  if (firstRun) return <FirstRunHome />;
  if (quiet && shelf.loading) return <div className="bv-home"><HomeBand title={greetingFor(profile?.display_name)} /><section className="bv-container bv-home-body"><Loading covers={2} lines={2} /></section></div>;

  const reads = (request.data?.current_reads || []).map(read => current.reads[read.entry.id] || read);
  const pins = current.pins !== undefined ? current.pins : pinned.data;
  const readingCount = request.data?.reading_count ?? reads.length;
  // The cards in Reading now, with a finished book's "How was it?" card where it stood.
  const cards = reads.map((read, index) => ({ read, index, finished: null }));
  for (const item of justFinished) {
    const standing = cards.findIndex(card => card.read.entry.id === item.entry.id);
    if (standing >= 0) cards[standing] = { ...cards[standing], finished: item };
    else cards.splice(Math.min(item.at, cards.length), 0, { read: null, index: -1, finished: item });
  }
  // A saved sheet keeps its card up to date in place; a finished book leaves Reading now once the library has refreshed.
  const saved = read => result => setOverride({ ...current, reads: { ...current.reads, [read.entry.id]: { entry: result.entry || read.entry, attempt: result.attempt } } });
  const finished = (read, index) => result => {
    if (!result.attempt?.reaction) setJustFinished(list => [...list.filter(item => item.entry.id !== read.entry.id), { entry: result.entry || read.entry, attempt: result.attempt, at: index }]);
    library.readingChanged(result.entry);
  };
  // Which card the phone swipe is showing, for the dots. Set only when it changes.
  const scrolled = () => {
    const box = swipe.current, first = box?.firstElementChild;
    if (!first) return;
    const index = Math.min(cards.length - 1, Math.round(box.scrollLeft / (first.getBoundingClientRect().width + parseFloat(getComputedStyle(box).columnGap || 0))));
    if (index !== dot) setDot(index);
  };
  const resting = !request.loading && !request.error && cards.length > 0;
  return <div className="bv-home bv-reading-home">
    <HomeBand title={greetingFor(profile?.display_name)} resting={resting}>
      {readingCount > 0 && <p className="bv-home-sub">You’re reading {books(readingCount)}</p>}
      {!request.loading && !request.error && readingCount > reads.length && <ButtonLink kind="text" size="compact" onBand to="/my-books?status=reading">See all current reads ({readingCount})</ButtonLink>}
    </HomeBand>
    {resting && <section className="bv-container bv-home-lift" aria-labelledby="bv-now-title">
      <h2 id="bv-now-title" className="bv-sr-only">Reading now</h2>
      <ul className={`bv-home-now${cards.length === 1 ? " is-one" : ""}`} ref={swipe} onScroll={narrow ? scrolled : undefined}>{cards.map((card, index) => <li key={(card.finished || card.read).entry.id}
        onFocus={narrow ? event => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" }) : undefined}>{card.finished
        ? <FinishedCard finished={card.finished} readOnly={library.readOnly} onSaved={result => library.rememberEntries([result.entry])} />
        : <ReadingCard read={card.read} first={index === 0} readOnly={library.readOnly} clubs={clubs} onSaved={saved(card.read)} onFinished={finished(card.read, card.index)} />}</li>)}</ul>
      {narrow && cards.length > 1 && <div className="bv-home-dots" aria-hidden="true">{cards.map((card, index) => <i key={(card.finished || card.read).entry.id} className={index === dot ? "on" : undefined} />)}</div>}
    </section>}
    <div className="bv-container bv-home-body">
      {library.readOnly && <p role="status" className="bv-notice">Your library is available to read. Changes are temporarily paused.</p>}
      <SlowReadingNotice loading={request.loading} />
      {!resting && <section className="bv-home-section" aria-labelledby="bv-now-title"><h2 id="bv-now-title" className="bv-sr-only">Reading now</h2>
        {request.loading ? <Loading covers={1} lines={2} />
          : request.error ? <Empty error title="Your reading couldn’t load." onRetry={request.retry}>Your books haven’t changed.</Empty>
          : request.data.paused_count ? <Empty title="A book can wait for you." action={<ButtonLink to="/my-books?status=paused" kind="text" size="compact">Open paused books</ButtonLink>} />
          : <Empty title="Nothing started yet." action={<ButtonLink to="/browse" kind="text" size="compact">Find a book</ButtonLink>}>Pick something below.</Empty>}</section>}
      {library.readingActions && !library.readOnly && <OnLoanHome loans={loans.loans} onChanged={loans.reload} />}
      {ready && !shelf.loading && loans.settled && <UpNext arrive={arrive} pins={pins} suggested={shelf.data ? suggestions(shelf.data.items, undefined, lent) : []} lent={lent} canEdit={Array.isArray(pins)} readOnly={library.readOnly}
        shelf={shelf.data} oldest={stats.data?.shelf?.oldest_waiting} exclude={upNextIds} onPinsChanged={result => setOverride({ ...current, pins: Array.isArray(result) ? result : [] })} />}
    </div>
  </div>;
}
