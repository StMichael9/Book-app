import LoanTag from "../lending/LoanTag.jsx";
import { useEffect, useId, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BookCover, EnglishTitle, ShelfActions } from "../ui-v2/primitives.jsx";
import AuthorLinks from "../ui-v2/AuthorLinks.jsx";
import { trackEvent } from "../ui-v2/events.js";
import BookMenu from "./BookMenu.jsx";
import "../../styles/ui-v2/reading-home.css";

const readingLabels = { reading: "Reading", paused: "Paused", finished: "Finished", dnf: "Stopped" };
const entryBook = entry => entry.book || { title: entry.private_title, cover_image_url: entry.private_catalogue?.cover_image_url, authors: entry.private_author ? [{ name: entry.private_author }] : [] };

export function SlowReadingNotice({ loading }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) return undefined;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [loading]);
  return loading && slow ? <p className="bv-notice" role="status">This is taking longer than usual. Your saved books haven’t changed. You can keep this page open or return to it later.</p> : null;
}

// Plain text wraps between words, so a separator never starts a line on narrow cards.
function StatusLine({ labels }) {
  const [lead, ...rest] = labels;
  if (!lead) return null;
  return <p className="bv-personal-book-state"><strong>{lead}</strong>{rest.length > 0 && <span>{` · ${rest.join(" · ")}`}</span>}</p>;
}

// "3 Jan 2026" from the entry's finished_on (a calendar day); nothing when there is none.
const finishedDate = value => { const date = typeof value === "string" ? new Date(`${value}T00:00:00`) : null; return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : ""; };

// One line of the list view: a small cover, the title (the link), the author and the shelf state. Like the card, one link per row.
export function LibraryEntryRow({ entry, readingActions, navigationState, onOpen, moreMenu }) {
  const book = entryBook(entry);
  const destination = readingActions ? `/my-books/${entry.id}` : entry.book ? `/book/${entry.book.id}` : null;
  navigationState = readingActions ? { ...navigationState, entry } : navigationState;
  const labels = [readingLabels[entry.reading_state], entry.is_wanted && "Want to read", entry.is_owned && "Owned", !entry.book && "Private book"].filter(Boolean);
  const finished = finishedDate(entry.finished_on);
  return <li className="bv-library-row bv-personal-book">
    <span className="bv-row-thumb" aria-hidden="true"><BookCover book={book} size="small" /></span>
    <div className="bv-row-title"><h3>{destination ? <Link to={destination} state={navigationState} onClick={onOpen}>{book.title}</Link> : book.title}</h3></div>
    <p className="bv-row-author"><AuthorLinks authors={book.authors} /></p>
    <p className="bv-row-shelf">{labels.join(" · ")}{entry.loan && <>{labels.length > 0 && " · "}<LoanTag loan={entry.loan} inline /></>}</p>
    {finished ? <p className="bv-row-finished">Finished {finished}</p> : <span className="bv-row-finished" aria-hidden="true" />}
    {moreMenu && entry.book_id && <BookMenu bookId={entry.book_id} title={book.title} readingState={entry.reading_state} />}
  </li>;
}

export function LibraryEntryCard({ entry, priority, readingActions, buyUrl, navigationState, onOpen, moreMenu }) {
  const book = entryBook(entry);
  const destination = readingActions ? `/my-books/${entry.id}` : entry.book ? `/book/${entry.book.id}` : null;
  // The entry travels with the click, so the workspace can draw the book's identity before its own request returns.
  navigationState = readingActions ? { ...navigationState, entry } : navigationState;
  const navigate = useNavigate(), noteId = useId();
  // The reader's own reason wins; otherwise the start of the book's description. Clicking it opens the book like the title,
  // and it is not a second tab stop: the title link carries it as its description.
  const reason = entry.save_note?.trim(), line = reason || entry.snippet;
  return <article className="bv-book-card bv-personal-book">
    {/* A sibling of the cover's link, never inside it. Private books have no catalogue book to list or pin, so no button. */}
    {moreMenu && entry.book_id && <BookMenu bookId={entry.book_id} title={book.title} readingState={entry.reading_state} />}
    {destination ? <Link className="bv-book-link" to={destination} state={navigationState} onClick={onOpen} tabIndex={-1} aria-label={`Open ${book.title}`}><BookCover book={book} priority={priority} /></Link> : <BookCover book={book} priority={priority} />}
    <h3>{destination ? <Link to={destination} state={navigationState} onClick={onOpen} aria-describedby={line ? noteId : undefined}>{book.title}</Link> : book.title}</h3>
    <EnglishTitle book={book} />
    <p className="bv-author"><AuthorLinks authors={book.authors} /></p>
    {line && <p id={noteId} className={`bv-card-line${reason ? " bv-card-line--reason" : ""}`} onClick={destination ? () => { onOpen?.(); navigate(destination, { state: navigationState }); } : undefined}>{line}</p>}
    {/* One status line on every card: the reading state leads, then the independent shelves. */}
    {entry.book && !readingActions ? <ShelfActions book={book} compact /> : <StatusLine labels={[readingLabels[entry.reading_state], entry.is_wanted && "Want to read", entry.is_owned && "Owned", !entry.book && "Private book"].filter(Boolean)} />}
    <LoanTag loan={entry.loan} />
    {buyUrl && <a className="bv-buy-link" href={buyUrl} target="_blank" rel="noopener noreferrer sponsored" onClick={() => trackEvent("get_copy_click", { placement: "want_card" })}>Find on Bookshop ↗</a>}
  </article>;
}
