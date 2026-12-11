import { useState } from "react";
import { Link } from "react-router-dom";
import { advanceClubBook, deleteClubBook, updateClubBook } from "../../api/clubs.js";
import { GetACopy } from "../ui-v2/primitives.jsx";
import { authorLabel } from "../ui-v2/data.js";
import { Plus } from "lucide-react";
import { Cover, ListRow, ListRows, Menu, RowIcon } from "../blocks/index.js";
import { ConfirmSheet } from "./ClubSheets.jsx";
import { dayDate, monthShort, named, positionLabel, shortDate } from "./clubFormat.js";
import { ADD_A_BOOK, CANCEL, EDIT_READING_PLAN, FINISH_AND_START, FINISH_CONFIRM, FINISH_THIS_BOOK, NOW_READING, NO_DATE_YET, READ_TOGETHER, REMOVE_BOOK, REMOVE_BOOK_TEXT, REMOVE_FROM_HISTORY, START_READING_NOW, UP_NEXT, READING_PLAN, SUGGEST_A_BOOK, endBy, part, readTo, finishFirstText, finishFirstTitle, finishText, finishTitle, fromDate, removeBookTitle } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// The reading plan, one row per part: "Part n" and where to read to by when, the part the club is on marked with the rust dot, and the part's own label when it has one.
function PlanRows({ book, next }) {
  const points = book.checkpoints || [];
  const rows = [...points.map((point, index) => ({ key: `c${point.id}`, number: index + 1, text: readTo(positionLabel(point.unit, point.value), point.due_on ? dayDate(point.due_on) : ""), label: point.label, current: next?.id === point.id })),
    ...(book.ends_on ? [{ key: "end", number: points.length + 1, text: endBy(shortDate(book.ends_on)) }] : [])];
  if (!rows.length) return null;
  return <ListRows aria-label={READING_PLAN}>{rows.map(row => <ListRow key={row.key} full title={<>{part(row.number)}{row.current && <span className="bv-new-dot" aria-hidden="true" />}</>}
    detail={<><span className="bvb-line">{row.text}</span>{row.label && <span className="bvb-line">{row.label}</span>}</>} />)}</ListRows>;
}

// One book: its cover at xs, the title (a link to the book's page, for everyone), the line that goes with it, and, for owners and admins, one ⋯ menu.
function BookRow({ book, large = false, menu, children }) {
  const authors = named(book.authors);
  return <ListRow full lead={<Cover book={{ title: book.title, cover_image_url: book.cover_image_url, authors }} size="xs" />} title={<Link to={`/book/${book.book_id}`}>{book.title}</Link>}
    detail={<>{large && authors.length > 0 && <span className="bvb-line">{authorLabel({ authors })}</span>}{children}</>}
    action={menu ? <Menu clear label={`Options for ${book.title}`} items={menu} /> : <span />} />;
}

const newestFirst = (a, b) => (b.ends_on || b.starts_on || "").localeCompare(a.ends_on || a.starts_on || "") || b.id - a.id;
const Head = ({ id, action, children }) => <div className="bvb-shape-sechead"><h2 id={id} className="bvb-shape-h3">{children}</h2>{action || null}</div>;

// The Books tab: Now reading with its plan, the vote (on phones), Up next (with Add a book for owners and admins in its heading line), and Read together (the club's history, newest first).
export default function BooksTab({ clubId, books, current, next, mod, onAddBook, onSuggest = null, onEditPlan, onChanged, choose = null }) {
  const upcoming = books.filter(book => book.status === "upcoming"), past = books.filter(book => book.status === "past").sort(newestFirst);
  const [ask, setAsk] = useState(null), [pending, setPending] = useState(false), [error, setError] = useState("");
  const close = () => { setAsk(null); setError(""); };
  const patch = (book, changes) => updateClubBook(clubId, book.id, changes);
  // Finishing and starting is one call (advance); on any failure the error shows and the club is fetched again, so the page shows what really happened.
  async function run(work) {
    setPending(true); setError("");
    try { await work(); setPending(false); close(); onChanged(); } catch { setError(SAVE_FAILED); setPending(false); onChanged(); }
  }
  const finish = () => run(() => advanceClubBook(clubId, current.id, upcoming[0]?.id));
  const startNow = book => run(() => (current ? advanceClubBook(clubId, current.id, book.id) : patch(book, { status: "current" })));
  const remove = () => run(() => deleteClubBook(clubId, ask.book.id));
  const startMenu = book => (current ? { id: "start", label: START_READING_NOW, onSelect: () => setAsk({ kind: "start", book }) } : { id: "start", label: START_READING_NOW, onSelect: () => startNow(book) });
  return <section aria-label="Books" className="bvb-shape">
    {!ask && error && <p className="bvb-field-error" role="alert">{error}</p>}
    {current && <section aria-labelledby="bv-club-now-h"><Head id="bv-club-now-h">{NOW_READING}</Head>
      <ListRows><BookRow book={current} large menu={mod ? [{ id: "plan", label: EDIT_READING_PLAN, onSelect: onEditPlan }, { id: "finish", label: FINISH_THIS_BOOK, onSelect: () => setAsk({ kind: "finish", book: current }) }, { id: "remove", label: REMOVE_BOOK, danger: true, onSelect: () => setAsk({ kind: "remove", book: current, label: REMOVE_BOOK }) }] : undefined}>
        </BookRow></ListRows><PlanRows book={current} next={next} /></section>}
    {choose}
    {(upcoming.length > 0 || mod) && <section aria-labelledby="bv-club-up-h"><Head id="bv-club-up-h">{UP_NEXT}</Head>
      <ListRows>{upcoming.map(book => <BookRow key={book.id} book={book} menu={mod ? [startMenu(book), { id: "remove", label: REMOVE_BOOK, danger: true, onSelect: () => setAsk({ kind: "remove", book, label: REMOVE_BOOK }) }] : undefined}>
        <span className="bvb-line">{book.starts_on ? fromDate(shortDate(book.starts_on)) : NO_DATE_YET}</span>{!mod && <GetACopy book={{ title: book.title, authors: named(book.authors) }} disclosure={false} />}</BookRow>)}
        {mod && <ListRow lead={<RowIcon icon={Plus} />} title={ADD_A_BOOK} onClick={onAddBook} />}
        {mod && onSuggest && <ListRow lead={<RowIcon icon={Plus} />} title={SUGGEST_A_BOOK} onClick={onSuggest} />}</ListRows></section>}
    {past.length > 0 && <section aria-labelledby="bv-club-past-h"><Head id="bv-club-past-h">{READ_TOGETHER}</Head>
      <ListRows>{past.map(book => <BookRow key={book.id} book={book} menu={mod ? [{ id: "remove", label: REMOVE_FROM_HISTORY, danger: true, onSelect: () => setAsk({ kind: "remove", book, label: REMOVE_FROM_HISTORY }) }] : undefined}>
        <span className="bvb-line">{monthShort(book.ends_on || book.starts_on)}</span></BookRow>)}</ListRows></section>}
    {ask?.kind === "finish" && <ConfirmSheet title={finishTitle(ask.book.title)} text={finishText(upcoming[0]?.title)} confirmLabel={FINISH_CONFIRM} cancelLabel={CANCEL} pending={pending} error={error} onClose={close} onConfirm={finish} />}
    {ask?.kind === "start" && <ConfirmSheet title={finishFirstTitle(current.title)} text={finishFirstText(current.title, ask.book.title)} confirmLabel={FINISH_AND_START} cancelLabel={CANCEL} pending={pending} error={error} onClose={close} onConfirm={() => startNow(ask.book)} />}
    {ask?.kind === "remove" && <ConfirmSheet title={removeBookTitle(ask.book.title)} text={REMOVE_BOOK_TEXT} confirmLabel={ask.label} cancelLabel={CANCEL} danger pending={pending} error={error} onClose={close} onConfirm={remove} />}
  </section>;
}
