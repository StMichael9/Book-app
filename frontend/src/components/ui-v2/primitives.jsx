import { createContext, useContext, useEffect, useId, useRef, useState, useMemo } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, BookOpen, Bookmark, Check, ExternalLink, Search, X } from "lucide-react";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { bookshopAffiliateUrl } from "../../api/affiliate.js";
import { trackEvent } from "./events.js";
import { useReader } from "./readerState.js";
import { authorLabel, bookSummary, englishTitle, prefetchBook, queueBook } from "./data.js";
import { coverTransition } from "./coverTransition.js";
import { coverFallback, coverSrc } from "../../api/coverUrl.js";
import AddToList from "../profile/AddToList.jsx";
import AuthorLinks from "./AuthorLinks.jsx";
import WhyPrompt from "./WhyPrompt.jsx";
import { markAsked, wasAsked } from "./whyAsked.js";
import { useServiceDown } from "../../hooks/useServiceDown.js";
import { buttonClass } from "../blocks/buttonClass.js";

export function Button({ children, variant = "primary", className = "", ...props }) {
  return <button type="button" className={`bv-button bv-button--${variant} ${className}`} {...props}>{children}</button>;
}

export function ActionLink({ children, to, variant = "primary", ...props }) {
  return <Link className={`bv-button bv-button--${variant}`} to={to} {...props}>{children}</Link>;
}

export function TextLink({ children, to, ...props }) {
  return <Link className="bv-text-link" to={to} {...props}>{children}</Link>;
}

export function EmptyState({ title, children, action, error = false, icon: Icon = Search, className = "" }) {
  return <section className={className ? `bv-empty ${className}` : "bv-empty"} aria-label={title}>
    <div className="bv-medallion"><Icon aria-hidden="true" /></div>
    <h2>{title}</h2>
    <div className="bv-muted" {...(error ? { role: "alert" } : {})}>{children}</div>
    {action && <div className="bv-empty-actions">{action}</div>}
  </section>;
}

const jacketTones = ["sage", "ivory", "rust", "forest", "ink"];
// A stable tint per title, so a book keeps the same jacket everywhere it appears.
function jacketTone(title = "") {
  let hash = 0;
  for (const character of title) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  return jacketTones[hash % jacketTones.length];
}

function Jacket({ book, className = "", ...props }) {
  return <div className={`bv-jacket bv-jacket--${jacketTone(book.title || "")} ${className}`} {...props}>
    <strong aria-hidden="true">{book.title || "Untitled book"}</strong>
    <span aria-hidden="true">{authorLabel(book)}</span>
  </div>;
}

// `disclosure={false}`: the caller shows the commission line once for the whole row.
export function GetACopy({ book, disclosure = true }) {
  const url = bookshopAffiliateUrl(book);
  return url ? <p className="bv-get-copy-quiet"><a href={url} target="_blank" rel="noopener noreferrer sponsored" onClick={() => trackEvent("get_copy_click", { placement: "want_card" })} aria-label={`Get a copy of ${book.title}, opens Bookshop.org in a new tab`}>Get a copy <ExternalLink aria-hidden="true" /></a>{disclosure && <small>Bookvane may earn a small commission.</small>}</p> : null;
}

export function EnglishTitle({ book }) {
  const text = englishTitle(book);
  return text ? <p className="bv-english-title" lang="en">{text}</p> : null;
}

// Marks the cover loaded in the DOM the moment its artwork arrives, so the jacket never lingers over a finished image
// while React catches up on a busy device. React then removes the jacket on its next render.
function arrived(node) {
  node.setAttribute("data-arrived", "");
}

// A real cover is about 2:3. Artwork from 0.58 to 0.76 (width over height) fills the frame, cropped evenly; anything squarer
// or narrower (an audiobook, a scan) is shown whole, with no frame behind it.
const fillsFrame = node => node.naturalHeight > 0 && node.naturalWidth / node.naturalHeight >= 0.58 && node.naturalWidth / node.naturalHeight <= 0.76;

function isCached(src) {
  if (!src || typeof Image === "undefined") return false;
  const probe = new Image();
  probe.src = src;
  return probe.complete && probe.naturalWidth > 0;
}

const CACHE_PATIENCE_MS = 1500;

export function BookCover({ book, priority = false, hero = false, size = "medium", decorative = false }) {
  const [failed, setFailed] = useState({ url: null, step: 0 });
  const [loadedUrl, setLoadedUrl] = useState(null), [freeUrl, setFreeUrl] = useState(null);
  const url = book.cover_image_url;
  // Step 0 is the image cache, step 1 Open Library directly, step 2 means no artwork could be had.
  const step = failed.url === url ? failed.step : 0;
  const src = step === 0 ? coverSrc(url, size) : step === 1 ? coverFallback(url, size) : null;
  // An image the browser already holds (back navigation, a card seen before) paints at once with no jacket underneath.
  const cached = useMemo(() => isCached(src), [src]);
  const loaded = loadedUrl === src || cached;
  const settle = node => { arrived(node); setLoadedUrl(src); setFreeUrl(fillsFrame(node) ? null : src); };
  const fail = () => setFailed({ url, step: step === 0 && coverFallback(url, size) ? 1 : 2 });
  // The image cache can take many seconds on a first fetch. If it hasn't answered in 1.5 s, ask Open Library directly (once).
  // The 1.5 s counts from when the cover is near the screen: a lazy cover further down isn't requested before then, so a timer
  // from mount would swap it to the slower Open Library copy before it was ever asked for.
  const box = useRef(null);
  useEffect(() => {
    if (step !== 0 || loaded || !src || !coverFallback(url, size)) return undefined;
    let timer = null;
    const start = () => { if (!timer) timer = setTimeout(() => setFailed({ url, step: 1 }), CACHE_PATIENCE_MS); };
    const node = box.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      start();
      return () => clearTimeout(timer);
    }
    const watch = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) start(); }, { rootMargin: "200px" });
    watch.observe(node);
    return () => { watch.disconnect(); clearTimeout(timer); };
  }, [step, loaded, src, url, size]);
  // The jacket (title and author) shows at once and the artwork fades in over it, so a card is never blank.
  // Once the artwork is in, the soft fill goes. Off-ratio artwork also loses the frame and carries its own shadow, bottom-aligned.
  return <div ref={box} className={`bv-cover${src && !loaded ? " bv-cover--loading" : ""}${src && loaded ? " bv-cover--ready" : ""}${src && loaded && freeUrl === src ? " bv-cover--free" : ""}`}>
    {(!src || !loaded) && <Jacket book={book} className="bv-cover-fallback" {...(src ? { "aria-hidden": true } : { role: "img", "aria-label": `Cover unavailable for ${book.title || "this book"}` })} />}
    {src && <img key={src} ref={node => {
      if (!node?.complete || node.naturalWidth === 0) return;
      if (!loaded) { settle(node); return; }
      // A cached image skips the path above, so its shape is checked here too. Set only on change, so renders can't loop.
      const shape = fillsFrame(node) ? null : src;
      if (shape !== freeUrl) setFreeUrl(shape);
    }}
      src={src} alt={decorative ? "" : `Cover of ${book.title || "this book"}`} loading={priority || hero ? "eager" : "lazy"}
      {...(hero ? { fetchPriority: "high" } : {})} decoding="async" onLoad={event => settle(event.currentTarget)} onError={fail} />}
  </div>;
}

// The shelf guidance every card would repeat. A results grid says it once, out of sight, and its cards' buttons point at it.
const SHELF_NOTES = {
  v3: "Want to read and Owned are separate. Changing one keeps the other.",
  legacy: "Want it, or already own it? Choose a shelf for this book.",
};
// Discover's grid, where each card has only the save mark (approved by Michael 6 Dec 2026). The book page keeps its own line.
const MARK_NOTE = "Tap the mark to save a book to Want to read.";
const ShelfNoteContext = createContext(null);

export function ShelfNote({ children, mark = false }) {
  const { mode } = useUserBooks();
  const id = useId();
  const text = mark ? MARK_NOTE : SHELF_NOTES[mode];
  return <ShelfNoteContext.Provider value={text ? id : null}>{text && <p id={id} className="bv-sr-only">{text}</p>}{children}</ShelfNoteContext.Provider>;
}

// `mark`: Discover's one quiet save mark on the cover (refresh F, mock 6, approved by Michael 6 Dec 2026). Want to read only, drawn as a
// round icon toggle; its name, pressed state, saving state and errors are the same as the button's. I own it stays on the book page.
// `page`: the book page (Book shape, 12 Dec 2026). Want to read is the page's one primary (secondary with a tick once saved), I own it is quiet text,
// the helper line stays visible, and Add to list is not here (it is in the page's ⋯ menu).
export function ShelfActions({ book, compact = false, hideError = false, mark = false, page = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  const auth = useAuth();
  const library = useUserBooks();
  const reader = useReader();
  const status = library.booksById[book.id]?.status;
  const entry = library.booksById[book.id];
  const lookupError = library.lookupErrors[book.id];
  const { mode, loadVisibleBooks } = library;
  useEffect(() => {
    if (auth.isAuthenticated && mode === "v3" && !book.lookupDeferred) loadVisibleBooks([book.id]).catch(() => {});
  }, [auth.isAuthenticated, auth.sessionGeneration, mode, loadVisibleBooks, book.id, book.lookupDeferred]);
  const busy = reader.busyIds.includes(book.id);
  const unknown = auth.isLoading || (auth.isAuthenticated && (!reader.libraryReady || library.loading || Boolean(library.error) || (library.mode === "v3" && !entry?.known)));
  const down = useServiceDown();
  const blocked = unknown || library.readOnly || down;
  const [why, setWhy] = useState(null);
  const controls = useRef(null);
  const known = !unknown;
  const helperId = useId();
  const pageNote = useContext(ShelfNoteContext);
  // A card repeats the same sentence for every book, so on cards it is left out and the grid says it once (ShelfNote).
  // Messages about this one book (saving, paused, errors, checking) stay on the card.
  const settled = !(busy || down || library.readOnly || lookupError || blocked);
  const noteHidden = compact && settled && (library.mode === "v3" || (library.mode === "legacy" && !status && Boolean(pageNote)));
  // Only the clicked button says "Saving…"; the other is disabled with its own label. After 3 s it says "Still saving…".
  const [pending, setPending] = useState(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => setSlow(true), 3000);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [pending]);
  async function saveToShelf(value) {
    const wasWanted = value === "want" && known && (library.mode === "v3" ? Boolean(entry?.is_wanted) : status === "want");
    setPending(value);
    let success;
    try { success = await reader.saveBook(book, value); } finally { setPending(null); }
    const params = new URLSearchParams(location.search);
    if (success && location.pathname === `/book/${book.id}` && ["want", "owned"].includes(params.get("save"))) {
      params.delete("save");
      navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
    }
    // Once per book, on the full page only, and only when the book has no reason yet.
    const saved = reader.lastSave.current;
    if (success && !compact && value === "want" && !wasWanted && saved?.bookId === book.id && saved.status === "want" && saved.entry && !saved.entry.save_note
      && (saved.entry.id ?? saved.entry.entry_id) != null && !wasAsked(book.id)) {
      markAsked(book.id);
      setWhy({ id: saved.entry.id ?? saved.entry.entry_id, version: saved.entry.version });
    }
  }
  const { setQuietToast } = reader;
  useEffect(() => {
    if (!why) return undefined;
    setQuietToast(true);
    return () => setQuietToast(false);
  }, [why, setQuietToast]);
  function closeWhy() { setWhy(null); requestAnimationFrame(() => controls.current?.querySelector('[data-shelf="want"]')?.focus()); }
  return <div ref={controls} className={`bv-shelf-controls ${compact ? "bv-shelf-controls--compact" : ""}${mark ? " bv-shelf-controls--mark" : ""}`}>
    <div className="bv-shelf-actions" role="group" aria-label={`Shelf for ${book.title}`}>
      {(mark ? ["want"] : ["want", "owned"]).map((value) => {
        const selected = known && (library.mode === "v3" ? entry?.[value === "owned" ? "is_owned" : "is_wanted"] : status === value);
        const Icon = selected ? Check : value === "want" ? Bookmark : BookOpen;
        // One wording everywhere: "Want to read" and "I own it" on the buttons, "Owned" once chosen. Narrow cards stack them.
        const visible = busy && pending === value ? (slow ? "Still saving…" : "Saving…") : value === "want" ? "Want to read" : selected ? "Owned" : "I own it";
        const action = `${selected ? "Remove" : "Add"} ${book.title} ${selected ? "from" : "to"} ${value === "owned" ? "Owned" : "Want to read"}`;
        if (mark) return <button key={value} type="button" className={`bv-save-mark${selected ? " is-on" : ""}`} data-shelf={value} disabled={busy || blocked}
          aria-pressed={Boolean(selected)} aria-describedby={noteHidden ? pageNote || undefined : helperId} aria-busy={busy || undefined} aria-label={action} title={visible}
          onClick={() => saveToShelf(value)}><Bookmark aria-hidden="true" fill={selected ? "currentColor" : "none"} /></button>;
        if (page) return <button key={value} type="button" className={buttonClass({ kind: value === "owned" ? "text" : selected ? "secondary" : "primary" })}
          data-shelf={value} disabled={busy || blocked} aria-pressed={Boolean(selected)} aria-describedby={noteHidden ? pageNote || undefined : helperId} aria-busy={busy || undefined}
          aria-label={action.toLowerCase().includes(visible.toLowerCase()) ? action : `${visible}: ${action}`} onClick={() => saveToShelf(value)}>
          {value === "want" ? <Icon aria-hidden="true" /> : selected && <Check aria-hidden="true" />}{visible}</button>;
        return <Button key={value}
          variant={selected ? "saved" : compact || value === "owned" ? "secondary" : "primary"}
          data-shelf={value} disabled={busy || blocked} aria-pressed={Boolean(selected)} aria-describedby={noteHidden ? pageNote || undefined : helperId}
          aria-label={action.toLowerCase().includes(visible.toLowerCase()) ? action : `${visible}: ${action}`}
          onClick={() => saveToShelf(value)}>
          <Icon aria-hidden="true" />{visible}
        </Button>;
      })}
    </div>
    {why && <WhyPrompt bookId={book.id} entry={why} onClose={closeWhy} />}
    {!noteHidden && <span id={helperId} className={!page && (compact || library.mode === "v3") ? "bv-sr-only" : "bv-help"}>
      {busy ? (slow ? "Still saving. This is taking longer than usual." : "Updating your shelf…") : down ? "Saving is paused for now" : library.readOnly ? "Your library is available to read. Changes are temporarily paused." : lookupError ? lookupError : blocked ? "Checking your saved books before making changes." : library.mode === "v3" ?
        "Want to read and Owned are separate. Changing one keeps the other." : status ?
        "Choose the other shelf to move this book. Select it again to remove it." : "Want it, or already own it? Choose a shelf for this book."}
    </span>}
    {!compact && !page && auth.isAuthenticated && <AddToList book={book} />}
    {lookupError && <Button variant="quiet" onClick={() => library.loadVisibleBooks([book.id], true).catch(() => {})}>Try saved status again</Button>}
    {!hideError && reader.saveErrors[book.id] && <p className="bv-field-error" role="alert">{reader.saveErrors[book.id]}</p>}
  </div>;
}

export function BookCard({ book, priority, buyUrl, preview = false, saveMark = false }) {
  const location = useLocation(), navigate = useNavigate();
  const state = { browseFrom: location.pathname === "/browse" ? location.pathname + location.search : "/browse", book: bookSummary(book) };
  const card = useRef(null);
  useEffect(() => {
    const node = card.current;
    if (!node || typeof IntersectionObserver === "undefined" || !Number.isSafeInteger(book.id)) return undefined;
    const observer = new IntersectionObserver(entries => { if (entries.some(item => item.isIntersecting)) { queueBook(book.id); observer.disconnect(); } });
    observer.observe(node);
    return () => observer.disconnect();
  }, [book.id]);
  const warm = () => prefetchBook(book.id);
  return <article className="bv-book-card" ref={card} onPointerEnter={warm} onTouchStart={warm} onFocus={warm}>
    {/* The title link is the keyboard stop; the cover stays a pointer shortcut. */}
    <Link className="bv-book-link" to={`/book/${book.id}`} state={state} tabIndex={-1} aria-label={`View ${book.title}`} onClick={event => coverTransition(event, navigate, `/book/${book.id}`, state)}><BookCover book={book} priority={priority} /></Link>
    <h3><Link to={`/book/${book.id}`} state={state} onClick={event => coverTransition(event, navigate, `/book/${book.id}`, state)}>{book.title || "Untitled book"}</Link></h3>
    <EnglishTitle book={book} />
    <p className="bv-author"><AuthorLinks authors={book.authors} /></p>
    {!preview && <ShelfActions book={book} compact mark={saveMark} />}
    {buyUrl && <a className="bv-buy-link" href={buyUrl} target="_blank" rel="noopener noreferrer sponsored" onClick={() => trackEvent("get_copy_click", { placement: "want_card" })}>Find on Bookshop <ArrowRight aria-hidden="true" /></a>}
  </article>;
}

export function BookGrid({ books, bookshop = false, preview = false }) {
  const hasAffiliate = bookshop && books.some((book) => bookshopAffiliateUrl(book));
  return <><ShelfNote><div className="bv-book-grid">{books.map((book, index) => <BookCard key={book.id} book={book} priority={index < 5} preview={preview} buyUrl={bookshop ? bookshopAffiliateUrl(book) : null} />)}</div></ShelfNote>
    {hasAffiliate && <p className="bv-help">Bookshop links are affiliate links. Bookvane may earn a commission if you purchase through them.</p>}</>;
}

// A page's real heading with skeletons where its data will go, for the moments before the page itself can render.
export function PageFrame({ title }) {
  return <section className="bv-container" aria-busy="true"><PageHeading title={title} /><LoadingCard /></section>;
}

// One soft card in the shape of a book row (one cover's cloth, two soft lines), for a page whose content is on its way. Michael's rule
// (6 Dec 2026): no blank rows; cloth for a single cover still loading is fine. "Loading books" is said to screen readers.
export function LoadingCard() {
  return <div role="status" aria-label="Loading books" aria-busy="true"><span className="bv-sr-only">Loading books…</span>
    <div className="bv-loading-card" aria-hidden="true"><div className="bv-cover bv-cover--loading"><ClothBlank /></div>
      <div className="bv-loading-card-lines"><div className="bv-skeleton bv-skeleton--title" /><div className="bv-skeleton bv-skeleton--line" /></div></div></div>;
}

// A plain cloth cover with no words, for a book still on its way. Loading places use it instead of an empty outline, so a
// cover slot is never blank: first cloth, then the book's own jacket or artwork.
const BLANK_TONES = ["sage", "ivory", "rust"];
export function ClothBlank({ index = 0 }) {
  return <div className={`bv-jacket bv-jacket--${BLANK_TONES[index % BLANK_TONES.length]} bv-jacket--blank`} aria-hidden="true" />;
}

// Where the books are the page itself (Discover, My Books, an author, onboarding), one row of covers stands in while they load:
// the grid shows its first row only, however many columns the screen has, never a wall of blank covers.
export function BookSkeletons({ count = 6 }) {
  return <div role="status" aria-label="Loading books" aria-busy="true">
    <span className="bv-sr-only">Loading books…</span>
    <div className="bv-book-grid bv-skeleton-row" aria-hidden="true">{Array.from({ length: count }, (_, index) => <div key={index}>
      <div className="bv-skeleton bv-skeleton--cover"><ClothBlank index={index} /></div><div className="bv-skeleton bv-skeleton--title" />
      <div className="bv-skeleton bv-skeleton--author" /><div className="bv-skeleton bv-skeleton--action" />
    </div>)}</div>
  </div>;
}

export function PageHeading({ title, children }) {
  return <header className="bv-page-heading"><h1>{title}</h1>{children && <div className="bv-muted">{children}</div>}</header>;
}

export function NativeDialog({ open, onClose, title, children, className = "", focusTitle = false }) {
  const ref = useRef(null);
  const id = useId();
  // What had focus when the dialog first rendered, before anything moves focus into it: a dialog that mounts open still gives focus back.
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  useEffect(() => {
    const dialog = ref.current;
    if (!open) { if (dialog.open) dialog.close(); return undefined; }
    const active = document.activeElement;
    const trigger = active && active !== document.body ? active : opener;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (!dialog.open) dialog.showModal();
    if (focusTitle) dialog.querySelector("h2")?.focus({ preventScroll: true });
    return () => {
      if (dialog.open) dialog.close();
      document.body.style.overflow = previous;
      // Closing a dialog can move focus once more as the browser settles (Chromium on Linux does), so focus is given back again on the next
      // frame, but only if nothing else has taken it since.
      const restore = () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }); };
      restore();
      requestAnimationFrame(() => { const now = document.activeElement; if (!now || now === document.body) restore(); });
    };
  }, [open, focusTitle, opener]);
  return <dialog ref={ref} className={`bv-dialog ${className}`} aria-labelledby={id}
    onKeyDown={(event) => {
      if (event.key !== "Tab") return;
      const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')]
        .filter((element) => element.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (first && ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last))) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      }
    }}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    }}>
    <div className="bv-dialog-heading"><h2 id={id} tabIndex={focusTitle ? -1 : undefined}>{title}</h2>
      <Button variant="quiet" className="bv-icon-button" aria-label={`Close ${title}`} onClick={onClose}><X aria-hidden="true" /></Button>
    </div>{children}
  </dialog>;
}

export function LibraryWarning() {
  const location = useLocation();
  const auth = useAuth();
  const library = useUserBooks();
  return location.pathname !== "/my-books" && auth.isAuthenticated && library.error ? <div className="bv-notice bv-notice--error">
    <AlertCircle aria-hidden="true" /><p role="alert">Your saved books couldn’t load. Try again before changing a shelf.</p>
    <Button variant="secondary" onClick={library.retryLoad}>Try again</Button>
  </div> : null;
}

export function SectionHeading({ title, children, to }) {
  return <div className="bv-section-heading"><div><h2>{title}</h2>{children && <p className="bv-muted">{children}</p>}</div>
    {to && <TextLink to={to}>Browse all <ArrowRight aria-hidden="true" /></TextLink>}
  </div>;
}
