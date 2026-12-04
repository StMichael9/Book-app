import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { Link } from "react-router-dom";
import { Users } from "lucide-react";
import { listClubs } from "../../api/clubs.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useRequest } from "../ui-v2/data.js";

// The reader's clubs, asked for once per page (the request layer shares it with the clubs list, so it is never asked twice).
// `enabled` lets a page hold the request back (Home waits until its own data has rendered).
export function useMyClubs(enabled = true) {
  const auth = useAuth();
  const request = useRequest(() => listClubs(), `clubs:${auth.sessionGeneration}`, enabled && auth.isAuthenticated);
  return request.data?.items || [];
}

// Whether any of the reader's clubs has something new since they last opened it (has_new on GET /me/clubs), for the nav dot.
// Asked for once the page is idle. Leaving a club page asks again, since opening the club is what marks it as seen.
export function useClubsHaveNew(enabled) {
  const auth = useAuth(), location = useLocation(), idle = useAfterIdle(enabled);
  const request = useRequest(() => listClubs(), `clubs:${auth.sessionGeneration}`, idle && enabled && auth.isAuthenticated);
  const inClub = location.pathname.startsWith("/clubs/"), was = useRef(inClub);
  const askAgain = useEffectEvent(() => request.retry());
  useEffect(() => { if (was.current && !inClub && idle) askAgain(); was.current = inClub; }, [inClub, idle]);
  return enabled && Boolean(request.data?.items?.some(club => club.has_new));
}

// True once `active` has been so and the browser is idle, so a request that is only decoration never delays first paint.
export function useAfterIdle(active) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!active || ready) return undefined;
    const arrive = () => setReady(true);
    if (typeof requestIdleCallback === "function") { const id = requestIdleCallback(arrive, { timeout: 2000 }); return () => cancelIdleCallback(id); }
    const id = setTimeout(arrive, 200);
    return () => clearTimeout(id);
  }, [active, ready]);
  return ready;
}

// The first club (by list order) whose current book is this book, or null.
export const clubWithBook = (clubs, bookId) => (bookId == null ? null : clubs.find(club => club.current_book?.book_id === bookId) || null);

// "With {club}": a small green line, shown where a book is also a club's current book.
export default function WithClub({ club }) {
  if (!club) return null;
  return <p className="bv-with-club"><Link to={`/clubs/${club.id}`}><Users aria-hidden="true" />With {club.name}</Link></p>;
}
