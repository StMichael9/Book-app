import { useEffect } from "react";
import { getForYou } from "../../../api/taste.js";
import { useAuth } from "../../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../../hooks/UserBooksContext.jsx";
import { BookCard } from "../../blocks/index.js";
import { useRequest } from "../../ui-v2/data.js";
import { useReader } from "../../ui-v2/readerState.js";
import AuthorLinks from "../../ui-v2/AuthorLinks.jsx";

// "taste" and "popular" carry no line: their wording isn't approved.
export function reasonLine(reason) {
  if (reason?.kind === "genre" && reason.tag?.label) return `Because you like ${reason.tag.label.toLowerCase()}`;
  if (reason?.kind === "author" && reason.author?.name) return `More by ${reason.author.name}`;
  return null;
}

// The For you chip's books: { items: [{ book, reason }], has_preferences }. It is asked for once the page is ready; a failure just leaves the chip out.
export function useForYou(enabled) {
  const auth = useAuth();
  return useRequest(() => getForYou(20).catch(() => null), `for-you:${auth.sessionGeneration}`, enabled);
}

// Tiles for books that aren't the reader's yet: the BookCard with the save mark (Want to read) on the cover and no Start. A tile opens the book's public
// page. `lines` is an optional line under each author, by book id (the For you reason).
export function SaveMarkTiles({ books, lines = {}, className = "bv-home-shelf" }) {
  const auth = useAuth(), library = useUserBooks(), reader = useReader();
  const ids = books.map(book => book.id), { mode, loadVisibleBooks } = library, key = ids.join(",");
  useEffect(() => { if (auth.isAuthenticated && mode === "v3" && ids.length) loadVisibleBooks(ids).catch(() => {}); }, [auth.isAuthenticated, auth.sessionGeneration, mode, loadVisibleBooks, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const failed = ids.map(id => reader.saveErrors[id]).find(Boolean);
  return <>
    <ul className={className}>{books.map(book => {
      const card = { ...book, cover_image_url: book.cover_image_url ?? book.cover_url };
      return <li key={book.id}><BookCard book={card} to={`/book/${book.id}`} authors={<AuthorLinks authors={book.authors || []} />} meta={lines[book.id] || undefined}
        mark={{ pressed: Boolean(library.booksById[book.id]?.is_wanted), onToggle: () => { if (!reader.busyIds.includes(book.id) && !library.readOnly) reader.saveBook(card, "want"); } }} /></li>;
    })}</ul>
    {failed && <p className="bv-home-error" role="alert">{failed}</p>}
  </>;
}

// The For you chip's tiles: the same tile as the rest of the shelf, with the reason line under the author.
export function ForYouShelf({ items, shown }) {
  const list = items.slice(0, shown);
  return <SaveMarkTiles books={list.map(item => item.book)} lines={Object.fromEntries(list.map(item => [item.book.id, reasonLine(item.reason)]))} />;
}
