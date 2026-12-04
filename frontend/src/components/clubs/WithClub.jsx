import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { Link } from "react-router-dom";
import { Users } from "lucide-react";
import { listClubs } from "../../api/clubs.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useRequest } from "../ui-v2/data.js";
import { readRequestCache, sharedRequest } from "../../api/requestCache.js";

// The reader's clubs, asked for once per page (the request layer shares it with the clubs list, so it is never asked twice).
// `enabled` lets a page hold the request back (Home waits until its own data has rendered).
export function useMyClubs(enabled = true) {
  const auth = useAuth();
  const request = useRequest(() => listClubs(), `clubs:${auth.sessionGeneration}`, enabled && auth.isAuthenticated);
  return request.data?.items || [];
}

// Whether any of the reader's clubs has something new since they last opened it (has_new on GET /me/clubs), for the nav dot.
// It reads the same kept answer Home and Your clubs use (key clubs:{session}) and asks the API only when nothing has loaded it yet,
// once the page is idle, so it never adds a call to a page that already asked. Leaving a club page asks once more, since opening
// the club is what marks it as seen. Every page change re-reads the kept answer, so a refresh made by another page shows here.
const DOT_DELAY_MS = 3000;
export function useClubsHaveNew(enabled) {
  const auth = useAuth(), location = useLocation(), on = enabled && auth.isAuthenticated;
  // The dot is never urgent: it waits a few seconds and then for idle, so a page's own clubs request (Home's, the list's) goes first
  // and this one reads its answer instead of asking again.
  const [late, setLate] = useState(false), idle = useAfterIdle(late);
  useEffect(() => { if (!on || late) return undefined; const timer = setTimeout(() => setLate(true), DOT_DELAY_MS); return () => clearTimeout(timer); }, [on, late]);
  const key = `clubs:${auth.sessionGeneration}`;
  const [answer, setAnswer] = useState({ key: null, items: null });
  const [round, setRound] = useState(0);
  const inClub = location.pathname.startsWith("/clubs/"), was = useRef(inClub);
  const asked = useRef(0); // the last round that went to the API; a later round asks once, then reads the kept answer again
  useEffect(() => { if (was.current && !inClub) setRound(value => value + 1); was.current = inClub; }, [inClub]);
  useEffect(() => {
    if (!on || !idle) return undefined;
    let active = true;
    const fresh = round > asked.current;
    if (fresh) asked.current = round;
    const kept = fresh ? null : readRequestCache(key);
    (kept ? Promise.resolve(kept.data) : sharedRequest(key, () => listClubs()))
      .then(data => { if (active) setAnswer({ key, items: data?.items || [] }); }, () => {});
    return () => { active = false; };
  }, [on, idle, key, round, location.pathname]);
  return on && answer.key === key && Boolean(answer.items?.some(club => club.has_new));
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
