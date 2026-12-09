import { useState } from "react";
import { Link } from "react-router-dom";
import { ensureLibraryBook } from "../../api/reading.js";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { authorLabel } from "../ui-v2/data.js";
import { Button, ClubEdge, Cover } from "../blocks/index.js";
import { checkpointPage, dayDate, pageOf, positionLabel, progressText, shareOf } from "./clubFormat.js";
import { colourFor } from "./clubPeople.js";
import { ADD_TO_MY_SHELF, ADD_TO_MY_SHELF_HELP, NOW_READING, NO_BOOK_CHOSEN, UPDATE_MY_PAGE, UP_TO_DATE, nextPart, pastIt, placeAria, readTo, readToByMeeting, whereClub, youreOn } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// Now reading: the club's book (cover, title, author), the shared fore-edge (your read part, the club's target, and who is where), where you are, and the one
// primary action. It changes with the situation: behind the part that's due, caught up, no reading plan yet, the book not on your shelf yet, nothing being read.
export default function NowReading({ book, people, summary, next, myPage, mine, myName, onShelf, update, onShelfChanged, meetingDay }) {
  const library = useUserBooks();
  const [adding, setAdding] = useState(false), [error, setError] = useState("");
  if (!book) return <section aria-label={NOW_READING} className="bvb-now"><p className="bvb-shape-sub">{NO_BOOK_CHOSEN}</p></section>;
  const points = book.checkpoints || [], hasPlan = points.length > 0 || Boolean(book.ends_on);
  const target = checkpointPage(next, book.page_count);
  const caughtUp = Boolean(hasPlan && next && myPage != null && target != null && myPage >= target);
  const following = caughtUp ? points[points.findIndex(point => point.id === next.id) + 1] : null;
  const shelved = onShelf !== false, share = shareOf(mine, book.page_count);
  const sharing = people.filter(member => !member.me && member.shares_progress && shareOf(member.progress, book.page_count) != null);
  const past = target == null ? 0 : summary ? summary.past_target ?? summary.bins.reduce((sum, count, index) => sum + (index * book.page_count / summary.bins.length >= target ? count : 0), 0)
    : sharing.filter(member => { const page = pageOf(member.progress, book.page_count); return page != null && page >= target; }).length;
  async function addToShelf() {
    if (adding) return;
    setAdding(true); setError("");
    try { const entry = await ensureLibraryBook(book.book_id, { is_wanted: true }); library.readingChanged(entry); onShelfChanged(); } catch { setError(SAVE_FAILED); }
    setAdding(false);
  }
  const readToMark = hasPlan && next && target != null && book.page_count ? Math.min(100, (target / book.page_count) * 100) : undefined;
  const planLine = hasPlan && next ? caughtUp ? UP_TO_DATE : meetingDay && next.due_on === meetingDay ? readToByMeeting(positionLabel(next.unit, next.value)) : readTo(positionLabel(next.unit, next.value), dayDate(next.due_on)) : "";
  const muted = [planLine, shelved && !caughtUp && past > 0 && hasPlan && next ? pastIt(past) : ""].filter(Boolean).join(" · ");
  const place = member => progressText({ shares_progress: true, progress: member.progress }, book.page_count);
  const others = sharing.map(member => ({ key: member.user_id, name: member.name, colour: colourFor(member.name), share: shareOf(member.progress, book.page_count), place: place(member) }));
  const me = shelved && myPage != null && share != null ? { name: myName, colour: colourFor(myName), share, place: `p. ${myPage}` } : null;
  const action = shelved
    ? <Button kind={caughtUp ? "secondary" : "primary"} className="bvb-now-action" full onClick={update.open}>{UPDATE_MY_PAGE}</Button>
    : <div className="bvb-stack"><Button kind="primary" disabled={adding} onClick={addToShelf}>{ADD_TO_MY_SHELF}</Button><Button kind="text" onClick={update.open}>{UPDATE_MY_PAGE}</Button></div>;
  return <section aria-label={NOW_READING} className="bvb-now">
    <div className="bvb-now-book">
      <Link className="bvb-now-cover" to={`/book/${book.book_id}`} tabIndex={-1} aria-label={`Open ${book.title}`}><Cover book={{ title: book.title, cover_image_url: book.cover_image_url, authors: book.authors }} size="m" /></Link>
      <div className="bvb-now-text"><h2 className="bvb-now-title"><Link to={`/book/${book.book_id}`}>{book.title}</Link></h2><p className="bvb-now-author">{authorLabel(book)}</p></div>
    </div>
    <ClubEdge label={whereClub(book.title)} title={`Reading progress for ${book.title}`} value={shelved && share != null ? Math.round(share * 100) : 0} readTo={readToMark} pageCount={book.page_count}
      mine={me} people={others} bins={summary?.bins || null} nameOf={(person, you) => placeAria(you ? "You" : person.name, person.place)} />
    <div className="bvb-now-where">
      {shelved && myPage != null && <p className="bvb-now-line"><b>{youreOn(myPage)}</b>{caughtUp && following && ` ${nextPart(positionLabel(following.unit, following.value), dayDate(following.due_on))}`}</p>}
      {muted && <p className="bvb-now-muted">{muted}</p>}
      {!shelved && <p className="bvb-now-muted">{ADD_TO_MY_SHELF_HELP}</p>}
    </div>
    {action}
    {(error || update.error) && <p className="bvb-field-error" role="alert">{error || update.error}</p>}
    {update.dialog}
  </section>;
}
