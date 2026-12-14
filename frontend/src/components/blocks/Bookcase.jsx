import { useEffect, useRef, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { Pin } from "lucide-react";
import { ClothBlank } from "../ui-v2/primitives.jsx";
import { Cover } from "./Cover.jsx";

// Three covers to a shelf on phones, four from 900px.
const QUERY = "(min-width: 900px)";
const subscribe = notify => { const media = window.matchMedia(QUERY); media.addEventListener("change", notify); return () => media.removeEventListener("change", notify); };
const useWide = () => useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);

// The bookcase (new piece, 13 Dec 2026): rows of face-out covers, each row standing on a 3px ink shelf with a soft ledge. A pinned cover
// carries a round pin badge, top right. Each tile is the Cover block and a link to its book, named by the title. The next page of 30 loads
// as the last shelf scrolls into view (`onMore`). `books` are { id, title, authors, cover_image_url, cover_color, pinned }.
export function Bookcase({ books, hasMore = false, onMore, linkState }) {
  const wide = useWide(), per = wide ? 4 : 3, end = useRef(null);
  useEffect(() => {
    if (!hasMore || !end.current || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) onMore?.(); }, { rootMargin: "400px" });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasMore, onMore, books.length]);
  const shelves = [];
  for (let index = 0; index < books.length; index += per) shelves.push(books.slice(index, index + per));
  return <div className="bvb-case">
    {shelves.map((shelf, row) => <ul key={row} className="bvb-shelf">{shelf.map(book => <li key={book.id} className="bvb-shelf-book">
      <Link to={`/book/${book.id}`} state={linkState ? linkState(book) : undefined} aria-label={book.title}><Cover book={book} size="m" /></Link>
      {book.pinned && <span className="bvb-pin" aria-hidden="true"><Pin /></span>}</li>)}</ul>)}
    {hasMore && <div ref={end} className="bvb-case-end" aria-hidden="true" />}
  </div>;
}

// The loading bookcase: six cloth jackets on two shelves at full size (three to a shelf on phones, four from 900px), so nothing jumps.
export function BookcaseSkeleton() {
  const wide = useWide(), per = wide ? 4 : 3;
  return <div className="bvb-case" aria-hidden="true">{[0, 1].map(row => <ul key={row} className="bvb-shelf">{Array.from({ length: per }, (_, index) => <li key={index} className="bvb-shelf-book">
    <div className="bvb-cover bvb-cover--m"><div className="bv-cover bv-cover--loading"><ClothBlank index={(row * per + index) % 3} /></div></div></li>)}</ul>)}</div>;
}
