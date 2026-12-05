import { Link, useLocation } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { getAuthorBooks } from "../../api/books.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { BookCover } from "./primitives.jsx";
import { useArrival } from "../reading/home/useArrival.js";
import { bookSummary, useRequest } from "./data.js";
import "../../styles/ui-v2/book-page.css";

// "More by {author}" under a book: the first author that has an id, up to five of their other books (four on a phone, by CSS), each a
// cover and a title linking to its page. "See all" opens the author page. Hidden when there is no author id, when fewer than two other
// books are left, or if the books can't be had.
const SHOWN = 5;

export default function MoreByAuthor({ book }) {
  const auth = useAuth(), location = useLocation();
  const author = (book?.authors || []).find(item => Number.isSafeInteger(item?.id) && item.id > 0 && item.name);
  const scope = auth.isAuthenticated ? "in" : "out";
  const request = useRequest(() => getAuthorBooks(author.id, 1), `more-by:${scope}:${auth.sessionGeneration}:${author?.id}`, Boolean(author) && !auth.isLoading);
  // Below the fold: nothing until the books are here, then a short fade (no blank row of covers; Michael, 6 Dec 2026).
  const arrive = useArrival(Boolean(request.data));
  if (!author || request.error || request.loading) return null;
  const others = (request.data?.items || []).filter(item => item.id !== book.id).slice(0, SHOWN);
  if (!request.loading && others.length < 2) return null;
  const from = location.pathname + location.search;
  return <section className={`bv-more-by ${arrive}`.trim()} aria-labelledby="bv-more-by-title">
    <div className="bv-more-by-head">
      <h2 id="bv-more-by-title">More by {author.name}</h2>
      <Link className="bv-more-by-all" to={`/author/${author.id}`}><span>See all</span><ChevronRight aria-hidden="true" /></Link>
    </div>
    {<ul className="bv-more-by-grid">{others.map(item => <li key={item.id}>
        <Link className="bv-book-link" to={`/book/${item.id}`} state={{ browseFrom: from, book: bookSummary(item) }} tabIndex={-1} aria-label={`View ${item.title}`}><BookCover book={item} /></Link>
        <h3><Link to={`/book/${item.id}`} state={{ browseFrom: from, book: bookSummary(item) }}>{item.title || "Untitled book"}</Link></h3>
      </li>)}</ul>}
  </section>;
}
