import LoanBlock from "../lending/LoanBlock.jsx";
import { usableTint } from "./coverTint.js";
import { useCallback, useEffect, useRef } from "react";
import { trackEvent } from "./events.js";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { getBookById } from "../../api/books.js";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import SaveContinuation from "./SaveContinuation.jsx";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useReader } from "./readerState.js";
import GetACopyBlock from "./GetACopyBlock.jsx";
import AuthorLinks from "./AuthorLinks.jsx";
import MoreByAuthor from "./MoreByAuthor.jsx";
import ShareButton from "./ShareButton.jsx";
import "../../styles/ui-v2/book-page.css";
import { formatYear, repeatsTitle, safeReturnTo, useRequest } from "./data.js";
import BookAbout from "./BookAbout.jsx";
import { useGenres } from "./useGenres.js";
import { useBookSeo } from "./bookSeo.js";
import PinToUpNext from "../reading/home/PinToUpNext.jsx";
import { ActionLink, BookCover, Button, ClothBlank, EmptyState, EnglishTitle, PageHeading, ShelfActions, TextLink } from "./primitives.jsx";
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
  const saved = reader.libraryReady && !library.loading && !library.error && library.booksById[bookId]?.status;
  const continuingSave = ["want", "owned"].includes(new URLSearchParams(location.search).get("save"));
  const sharedVisit = new URLSearchParams(location.search).get("src") === "share" && Boolean(book);
  if (continuingSave) signedInFrom.add(String(bookId));
  useEffect(() => { if (sharedVisit) trackEvent("share_visit", { src: "share" }); }, [sharedVisit, bookId]);
  return <section className="bv-container">
    <div className="bv-breadcrumb"><TextLink to={browseFrom} onClick={event => {
      // Back means the page the reader came from. A direct link has no in-app history, so it goes to Discover.
      if (signedInFrom.delete(String(bookId)) || location.key === "default" || event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
      event.preventDefault(); navigate(-1);
    }}><ArrowLeft aria-hidden="true" />Back</TextLink></div>
    {!book && request.loading ? <div key="loading" className="bv-detail" ref={trackLoading}>
      <div className="bv-detail-art"><div className="bv-skeleton bv-skeleton--cover bv-detail-cover-placeholder"><ClothBlank /></div></div>
      <div className="bv-detail-body">
        <div className="bv-book-head"><PageHeading title="Loading your book…" /><div className="bv-skeleton bv-skeleton--title" /></div>
        <div className="bv-book-about"><section className="bv-description" aria-busy="true"><h2>About this book</h2><div className="bv-description-pending" aria-hidden="true"><div className="bv-skeleton bv-skeleton--line" /><div className="bv-skeleton bv-skeleton--line" /><div className="bv-skeleton bv-skeleton--line bv-skeleton--short" /></div></section></div>
      </div></div> : (request.error && !request.data) || !book ? <div key="error" ref={trackError}><EmptyState error title={request.error?.status === 404 ? "This book couldn’t be found." : "This book couldn’t load."} action={<><Button onClick={() => { restoreHeadingFocus.current = true; request.retry(); }}>Try again</Button><ActionLink to="/browse" variant="secondary">Discover books</ActionLink></>}>Try again or explore another title.</EmptyState></div> : <>
    {/* The header band takes a muted tint of the cover's own colour (cover_color, refresh C, mock 1); none when the book has no colour. */}
    <article className={`bv-detail${tintOf(book) ? " bv-detail--tinted" : ""}`} style={tintOf(book) ? { "--bv-book-tint": tintOf(book) } : undefined} aria-labelledby="bv-book-title" ref={trackArticle}>
      <div className="bv-detail-art"><BookCover book={book} priority size="large" /></div>
      <div className="bv-detail-body">
        <div className="bv-book-head">
          <h1 id="bv-book-title" tabIndex={-1} ref={completeFocusTransition}>{book.title || "Untitled book"}</h1>
          <EnglishTitle book={book} />
          {book.subtitle && !repeatsTitle(book.title, book.subtitle) && <p className="bv-lead bv-muted">{book.subtitle}</p>}
          <p className="bv-detail-author"><AuthorLinks authors={book.authors} primary /></p>
          {(book.published_year != null || book.page_count > 0) && <dl className="bv-book-metadata">
            {book.published_year != null && <div><dt>Published</dt><dd>{formatYear(book.published_year)}</dd></div>}{book.page_count > 0 && <div><dt>Pages</dt><dd>{book.page_count}</dd></div>}
          </dl>}
        </div>
        {/* Shelf choices come before everything else so they're on a phone's first screen. */}
        <div className="bv-book-actions">
          <ShelfActions book={book} hideError={continuingSave} /><PinToUpNext bookId={bookId} /><SaveContinuation />
          {library.readingActions && <Link className="bv-open-link" to={`/my-books/start/${book.id}`}><span>Open or start your reading</span><ArrowRight aria-hidden="true" /></Link>}
          {saved && <TextLink to="/my-books">View My Books <ArrowRight aria-hidden="true" /></TextLink>}
          <ShareButton path={`/book/${book.id}`} title={book.title} text={`${book.title}${book.authors?.[0]?.name ? ` by ${book.authors[0].name}` : ""} on Bookvane`} />
          {auth.isAuthenticated && library.readingActions && !library.readOnly && reader.libraryReady && !library.loading && !library.error && library.booksById[book.id]?.known && <LoanBlock key={book.id} entryId={library.booksById[book.id]?.id ?? null} bookId={book.id} isOwned={Boolean(library.booksById[book.id]?.is_owned)} book={book} />}
        </div>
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
  </section>;
}
