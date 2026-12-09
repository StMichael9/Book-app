import { Link, useNavigate } from "react-router-dom";
import { homeKeys, loadHomeShelf } from "../../api/earlyStart.js";
import { getUpNext } from "../../api/home.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import AuthorLinks from "../ui-v2/AuthorLinks.jsx";
import { useRequest } from "../ui-v2/data.js";
import { Button, Cover } from "../blocks/index.js";
import { cardFromPin, coverBook, startReading, suggestions } from "./home/homeLogic.js";

// After a finish: the first book on the reader's Up next list (the pins, or else the suggestions from the shelf; the same source as Home),
// with Start reading. Nothing shows when the list is empty.
export default function UpNextCard({ currentEntryId, enabled }) {
  const auth = useAuth(), library = useUserBooks(), go = useNavigate();
  const keys = homeKeys(`${auth.sessionGeneration}:${library.revision}`);
  const pins = useRequest(() => getUpNext().catch(() => null), keys.pins, enabled);
  const pinned = Array.isArray(pins.data) ? pins.data.filter(pin => pin.entry_id !== currentEntryId) : [];
  const shelf = useRequest(() => loadHomeShelf().catch(() => null), keys.shelf, enabled && !pins.loading && pinned.length === 0);
  const card = pinned[0] ? cardFromPin(pinned[0]) : shelf.data ? suggestions(shelf.data.items.filter(entry => entry.id !== currentEntryId), 1)[0] : null;
  const command = useReadingCommand("Up next couldn’t start that book. Please try again.");
  if (!enabled || !card) return null;
  const start = () => command.run(() => startReading(card.entry_id), result => { if (result?.entry) library.readingChanged(result.entry); go(`/my-books/${card.entry_id}`); });
  return <section className="bvr-next" aria-label="Up next">
    <Cover size="s" book={coverBook(card)} />
    <div>
      <small>Up next</small>
      <h3><Link to={`/my-books/${card.entry_id}`}>{card.title}</Link></h3>
      <p><AuthorLinks names={card.authors} ids={card.author_ids} /></p>
      {!library.readOnly && <Button kind="text" size="compact" busy={command.pending} aria-label={`Start reading ${card.title}`} onClick={start}>{command.pending ? "Opening…" : "Start reading"}</Button>}
      {command.error && <p role="alert" className="bvr-error">{command.error}</p>}
    </div>
  </section>;
}
