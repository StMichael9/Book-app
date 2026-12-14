import { useReadingLending } from "../lending/ReadingLending.jsx";
import { useReadingPin } from "../reading/useReadingPin.js";
import AddToList from "../profile/AddToList.jsx";
import { useBookcaseItems } from "../profile/useBookcase.js";
import { ButtonLink, Cover, Menu, Sheet } from "../blocks/index.js";
import "../../styles/ui-v2/reading-page.css";
import { usableTint } from "./coverTint.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { trackEvent } from "./events.js";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, ChevronLeft } from "lucide-react";
import { getBookById } from "../../api/books.js";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import SaveContinuation from "./SaveContinuation.jsx";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useReader } from "./readerState.js";
import GetACopyBlock from "./GetACopyBlock.jsx";
import AuthorLinks from "./AuthorLinks.jsx";
import MoreByAuthor from "./MoreByAuthor.jsx";
import { useShare } from "./ShareButton.jsx";
import "../../styles/ui-v2/book-page.css";
import { formatYear, repeatsTitle, safeReturnTo, useRequest } from "./data.js";
import BookAbout from "./BookAbout.jsx";
import { useGenres } from "./useGenres.js";
import { useBookSeo } from "./bookSeo.js";
import { ActionLink, Button, ClothBlank, EmptyState, EnglishTitle, PageHeading, ShelfActions } from "./primitives.jsx";
import { useParams } from "react-router-dom";

export { BrowsePage } from "./DiscoverPage.jsx";

// Books the reader signed in from: their history holds the book twice around the sign-in, so Back uses the link instead.
const signedInFrom = new Set();

// A book's cover colour, only when it is a plain "#rrggbb" (anything else is ignored, so a bad value never reaches the style).
const tintOf = book => usableTint(book?.cover_color);

export function BookPage() {
  const { bookId } = useParams();
  const { labelFor } = useGenres();
  const library = useUserBooks();
  const auth = useAuth();
  const reader = useReader();
  const location = useLocation();
  const navigate = useNavigate();
  const candidate = safeReturnTo(new URLSearchParams(location.search).get("from") || location.state?.browseFrom, "/browse");
  const browseFrom = candidate.split("?")[0] === "/browse" ? candidate : "/browse";
  const request = useRequest(() => getBookById(bookId), `book:${bookId}`);
  // Opened from a card: draw its title, cover and facts at once; the description and subjects fill in when the request returns.
  const seed = String(location.state?.book?.id) === String(bookId) ? location.state.book : null;
  const book = request.data || seed;
  useBookSeo(book);
  const loadingNode = useRef(null), errorNode = useRef(null), articleNode = useRef(null), restoreHeadingFocus = useRef(false);
  const completeFocusTransition = useCallback(node => {
    if (!node) return;
    const restore = restoreHeadingFocus.current;
    restoreHeadingFocus.current = false;
    const heading = node.matches("h1") ? node : node.querySelector("h1, h2");
    if (restore && heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }, []);
  const trackLoading = useCallback(node => {
    if (!node && loadingNode.current) restoreHeadingFocus.current = loadingNode.current.contains(document.activeElement);
    loadingNode.current = node;
    completeFocusTransition(node);
  }, [completeFocusTransition]);
  // The card-seeded page is an article from the first frame; if its request then fails, the error panel inherits its focus.
  const trackArticle = useCallback(node => {
    if (!node && articleNode.current?.contains(document.activeElement)) restoreHeadingFocus.current = true;
    articleNode.current = node;
  }, []);
  const trackError = useCallback(node => {
    // Safari pointer activation may focus main rather than the Retry button.
    // Preserve the explicit retry intent until the next loading mount consumes it.
    if (!node && errorNode.current?.contains(document.activeElement)) restoreHeadingFocus.current = true;
    errorNode.current = node;
    completeFocusTransition(node);
  }, [completeFocusTransition]);
  const continuingSave = ["want", "owned"].includes(new URLSearchParams(location.search).get("save"));
  const sharedVisit = new URLSearchParams(location.search).get("src") === "share" && Boolean(book);
  if (continuingSave) signedInFrom.add(String(bookId));
  useEffect(() => { if (sharedVisit) trackEvent("share_visit", { src: "share" }); }, [sharedVisit, bookId]);
  // The ⋯ menu (Book shape): Add to list, Pin to Up next, Lend this book, I borrowed this, then Share after a divider.
  // Pin and lending need the reader's entry for this book, so they wait for the same live lookup as the shelf buttons.
  const entry = library.booksById[bookId];
  const known = Boolean(book) && auth.isAuthenticated && library.readingActions && !library.readOnly && reader.libraryReady && !library.loading && !library.error && Boolean(entry?.known);
  const [note, setNote] = useState(""), [listOpen, setListOpen] = useState(false);
  useEffect(() => {
    if (!note) return undefined;
    const timer = setTimeout(() => setNote(""), 4000);
    return () => clearTimeout(timer);
  }, [note]);
  const pin = useReadingPin(known && entry.id && entry.status ? { id: entry.id, book_id: book.id, reading_state: entry.reading_state } : null, setNote);
  const lending = useReadingLending({
    entry: known ? { id: entry.id ?? null, book_id: book.id, is_owned: Boolean(entry.is_owned) } : null,
    book: book ? { title: book.title, cover_image_url: book.cover_image_url || null, authors: book.authors || [] } : null,
  });
  const share = useShare({ path: `/book/${book?.id}`, title: book?.title, text: `${book?.title}${book?.authors?.[0]?.name ? ` by ${book.authors[0].name}` : ""} on Bookvane` });
  const bookcase = useBookcaseItems(book?.id, known && Boolean(entry.id), setNote);
  const menuItems = [
    auth.isAuthenticated && { id: "list", label: "Add to list", onSelect: () => setListOpen(true) },
    ...bookcase, pin.item, ...lending.items,
    { id: "share", label: "Share", divider: true, onSelect: share.share },
  ].filter(Boolean);
  const showing = Boolean(book) && !(request.error && !request.data);
  const facts = book ? [book.published_year != null && `Published ${formatYear(book.published_year)}`, book.page_count > 0 && `${book.page_count} ${book.page_count === 1 ? "page" : "pages"}`].filter(Boolean).join(" · ") : "";
  return <section className="bv-container">
    <div className="bv-book-bar">
      <div className="bv-breadcrumb"><ButtonLink kind="text" to={browseFrom} onClick={event => {
        // Back means the page the reader came from. A direct link has no in-app history, so it goes to Discover.
        if (signedInFrom.delete(String(bookId)) || location.key === "default" || event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
        event.preventDefault(); navigate(-1);
      }}><ChevronLeft aria-hidden="true" />Back</ButtonLink></div>
      {showing && <Menu label={`Options for ${book.title || "this book"}`} title={book.title} items={menuItems} />}
    </div>
    {!book && request.loading ? <div key="loading" className="bv-detail" ref={trackLoading}>
      <div className="bv-detail-art"><div className="bv-skeleton bv-skeleton--cover bv-detail-cover-placeholder"><ClothBlank /></div>
        <div className="bv-book-head"><PageHeading title="Loading your book…" /><div className="bv-skeleton bv-skeleton--title" /></div></div>
      <div className="bv-detail-body">
        <div className="bv-book-about"><section className="bv-description" aria-busy="true"><h2>About this book</h2><div className="bv-description-pending" aria-hidden="true"><div className="bv-skeleton bv-skeleton--line" /><div className="bv-skeleton bv-skeleton--line" /><div className="bv-skeleton bv-skeleton--line bv-skeleton--short" /></div></section></div>
      </div></div> : (request.error && !request.data) || !book ? <div key="error" ref={trackError}><EmptyState error title={request.error?.status === 404 ? "This book couldn’t be found." : "This book couldn’t load."} action={<><Button onClick={() => { restoreHeadingFocus.current = true; request.retry(); }}>Try again</Button><ActionLink to="/browse" variant="secondary">Discover books</ActionLink></>}>Try again or explore another title.</EmptyState></div> : <>
    {/* The header band takes a muted tint of the cover's own colour (cover_color, refresh C, mock 1); none when the book has no colour. */}
    <article className={`bv-detail${tintOf(book) ? " bv-detail--tinted" : ""}`} style={tintOf(book) ? { "--bv-book-tint": tintOf(book) } : undefined} aria-labelledby="bv-book-title" ref={trackArticle}>
      <div className="bv-detail-art">
        <Cover book={book} size="l" priority />
        <div className="bv-book-head">
          <h1 id="bv-book-title" tabIndex={-1} ref={completeFocusTransition}>{book.title || "Untitled book"}</h1>
          <EnglishTitle book={book} />
          {book.subtitle && !repeatsTitle(book.title, book.subtitle) && <p className="bv-lead bv-muted">{book.subtitle}</p>}
          <p className="bv-detail-author"><AuthorLinks authors={book.authors} primary /></p>
          {facts && <p className="bv-book-metadata">{facts}</p>}
        </div>
      </div>
      <div className="bv-detail-body">
        {/* One primary (Want to read), two quiet text actions; everything else is in the ⋯ menu. */}
        <div className="bv-book-actions">
          <ShelfActions page book={book} hideError={continuingSave} /><SaveContinuation />
          {library.readingActions && <ButtonLink kind="text" className="bv-book-open" to={`/my-books/start/${book.id}`}>Open or start your reading<ArrowRight aria-hidden="true" /></ButtonLink>}
          <p className="bv-book-note" role="status">{note || share.message}</p>
        </div>
        {lending.node}
        <div className="bv-book-about">
          {request.data ? <BookAbout key={book.id} book={book} />
            : <section className="bv-description" aria-busy="true"><h2>About this book</h2><div className="bv-description-pending" aria-hidden="true"><div className="bv-skeleton bv-skeleton--line" /><div className="bv-skeleton bv-skeleton--line" /><div className="bv-skeleton bv-skeleton--line bv-skeleton--short" /></div></section>}
          {!request.data && <div className="bv-book-tags bv-book-tags--pending" aria-hidden="true" />}
          {book.tags?.some(tag => labelFor(tag.name)) && <div className="bv-book-tags">{book.tags.map((tag) => labelFor(tag.name) && <Link key={tag.id} to={`/browse?tag=${encodeURIComponent(tag.name)}`}>{labelFor(tag.name)}</Link>)}</div>}
          <GetACopyBlock book={book} />
        </div>
      </div>
    </article>
    <MoreByAuthor book={book} />
    </>}
    {showing && listOpen && <Sheet open onClose={() => setListOpen(false)} title="Add to list" cancelLabel="Close"><AddToList book={{ id: book.id, title: book.title }} menu onChange={setNote} onClose={() => setListOpen(false)} /></Sheet>}
    {showing && lending.sheets}
  </section>;
}
