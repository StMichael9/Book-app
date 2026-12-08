import { useState } from "react";
import { ensureLibraryBook } from "../../api/reading.js";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { BookCard, Button } from "../blocks/index.js";
import { checkpointPage, dayDate, pageOf, positionLabel, shareOf } from "./clubFormat.js";
import { ADD_TO_MY_SHELF, ADD_TO_MY_SHELF_HELP, NOW_READING, NO_BOOK_CHOSEN, THIS_WEEK, UPDATE_MY_PAGE, UP_TO_DATE, nextPart, pastPage, readTo, readToByMeeting, youreOn } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";
const Line = ({ children }) => <span className="bvb-line">{children}</span>;

// This week: the book as the wide card (with the rust read-to mark on its fore-edge), where the club should be, where you are, and the one primary
// action. It changes with the situation: behind the part that's due, caught up, no reading plan yet, the book not on your shelf yet, nothing being read.
export default function ThisWeek({ book, people, next, myPage, mine, onShelf, update, onShelfChanged, meetingDay }) {
  const library = useUserBooks();
  const [adding, setAdding] = useState(false), [error, setError] = useState("");
  if (!book) return <section aria-labelledby="bv-club-week-h"><h2 id="bv-club-week-h" className="bvb-shape-h3 bvb-shape-sechead">{THIS_WEEK}</h2><p className="bvb-shape-sub">{NO_BOOK_CHOSEN}</p></section>;
  const points = book.checkpoints || [], hasPlan = points.length > 0 || Boolean(book.ends_on);
  const target = checkpointPage(next, book.page_count);
  const caughtUp = Boolean(hasPlan && next && myPage != null && target != null && myPage >= target);
  const following = caughtUp ? points[points.findIndex(point => point.id === next.id) + 1] : null;
  const share = shareOf(mine, book.page_count);
  const past = target == null ? 0 : people.filter(member => member.shares_progress).filter(member => { const page = pageOf(member.progress, book.page_count); return page != null && page >= target; }).length;
  async function addToShelf() {
    if (adding) return;
    setAdding(true); setError("");
    try { const entry = await ensureLibraryBook(book.book_id, { is_wanted: true }); library.readingChanged(entry); onShelfChanged(); } catch { setError(SAVE_FAILED); }
    setAdding(false);
  }
  const shelved = onShelf !== false;
  const readToMark = shelved && hasPlan && next && book.page_count && target != null ? Math.min(100, (target / book.page_count) * 100) : undefined;
  const meta = <>
    {hasPlan && next && <Line>{caughtUp ? UP_TO_DATE : meetingDay && next.due_on === meetingDay ? readToByMeeting(positionLabel(next.unit, next.value)) : readTo(positionLabel(next.unit, next.value), dayDate(next.due_on))}</Line>}
    {shelved && myPage != null && <Line><b>{youreOn(myPage)}</b>{caughtUp && following && ` ${nextPart(positionLabel(following.unit, following.value), dayDate(following.due_on))}`}</Line>}
    {shelved && !caughtUp && past > 0 && <Line>{pastPage(past, target)}</Line>}
    {!shelved && <Line>{ADD_TO_MY_SHELF_HELP}</Line>}
  </>;
  const action = shelved
    ? <Button kind={caughtUp ? "secondary" : "primary"} className="bvb-shape-wide" disabled={update.opening} onClick={update.open}>{UPDATE_MY_PAGE}</Button>
    : <div className="bvb-stack"><Button kind="primary" disabled={adding} onClick={addToShelf}>{ADD_TO_MY_SHELF}</Button><Button kind="text" disabled={update.opening} onClick={update.open}>{UPDATE_MY_PAGE}</Button></div>;
  return <section aria-labelledby="bv-club-week-h">
    <h2 id="bv-club-week-h" className="bvb-shape-h3 bvb-shape-sechead">{hasPlan ? THIS_WEEK : NOW_READING}</h2>
    <BookCard book={{ title: book.title, cover_image_url: book.cover_image_url, authors: book.authors }} kind="wide" to={`/book/${book.book_id}`}
      progress={shelved && share != null ? { value: Math.round(share * 100), label: `Reading progress for ${book.title}`, readTo: readToMark } : undefined} meta={meta} action={action} />
    {(error || update.error) && <p className="bvb-field-error" role="alert">{error || update.error}</p>}
    {update.dialog}
  </section>;
}
