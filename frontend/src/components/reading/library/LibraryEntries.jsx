import { BookCard, Cover, ListRow } from "../../blocks/index.js";
import { authorLabel } from "../../ui-v2/data.js";
import { ShelfActions } from "../../ui-v2/primitives.jsx";

const entryBook = entry => entry.book || { title: entry.private_title, cover_image_url: entry.private_catalogue?.cover_image_url, authors: entry.private_author ? [{ name: entry.private_author }] : [] };

// "Nov 2026" from the entry's finished_on (a calendar day); nothing when there is none.
const finishedMonth = value => { const date = typeof value === "string" ? new Date(`${value}T00:00:00`) : null; return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("en-GB", { month: "short", year: "numeric" }) : ""; };

// What a book shows besides its author depends on its shelf: a reading book its progress, a finished one its month, a paused one "Paused".
function entryNote(entry, percent) {
  if (entry.reading_state === "reading") return percent == null ? null : { percent, text: `${percent}%` };
  if (entry.reading_state === "finished") { const month = finishedMonth(entry.finished_on); return month ? { text: `Finished ${month}` } : null; }
  if (entry.reading_state === "paused") return { text: "Paused" };
  return null;
}

const destinationOf = (entry, readingActions) => (readingActions ? `/my-books/${entry.id}` : entry.book ? `/book/${entry.book.id}` : null);
// The entry travels with the click, so the reading page can draw the book's identity before its own request returns.
const linkPropsOf = (entry, readingActions, navigationState, onOpen) => ({ state: readingActions ? { ...navigationState, entry } : navigationState, onClick: onOpen });

export function LibraryCard({ entry, percent, priority, readingActions, navigationState, onOpen }) {
  const book = entryBook(entry), note = entryNote(entry, percent), to = destinationOf(entry, readingActions);
  // A reader without the reading features keeps the Want to read / Owned toggles on the card (the one action a tile has).
  return <BookCard book={book} to={to || undefined} priority={priority} action={entry.book && !readingActions ? <ShelfActions book={book} compact /> : undefined} linkProps={linkPropsOf(entry, readingActions, navigationState, onOpen)}
    meta={note && !note.percent ? note.text : undefined} progress={note?.percent != null ? { value: note.percent, label: `Reading progress for ${book.title}` } : undefined} />;
}

export function LibraryRow({ entry, percent, readingActions, navigationState, onOpen }) {
  const book = entryBook(entry), note = entryNote(entry, percent), to = destinationOf(entry, readingActions);
  return <ListRow lead={<Cover book={book} size="xs" />} title={book.title} detail={`${authorLabel(book)}${note ? ` · ${note.text}` : ""}`}
    to={to || undefined} linkProps={linkPropsOf(entry, readingActions, navigationState, onOpen)} />;
}
