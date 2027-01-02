import { useEffect, useLayoutEffect, useRef, useState } from "react";
import AuthorLinks from "../ui-v2/AuthorLinks.jsx";
import ShareListButton from "../share/ShareListButton.jsx";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronLeft, Globe, Lock, Plus, X } from "lucide-react";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { addListBook, deleteList, getBookcase, getList, getLists, getPublicBookcase, getPublicList, getPublicProfile, orderList, removeListBook, updateList } from "../../api/profile.js";
import { useReader } from "../ui-v2/readerState.js";
import { useRequest } from "../ui-v2/data.js";
import { getLibraryPage } from "../../api/reading.js";
import { BookCover, Button, NativeDialog, TextLink } from "../ui-v2/primitives.jsx";
import ListArt, { SpineBlock } from "./ListArt.jsx";
import { HandleField, SheetFacts } from "./ProfileSheets.jsx";
import { HANDLE, HANDLE_ERROR, saveMessage } from "./profileForm.js";
import { collapse, expand, slideFrom } from "./motion.js";
import { useProfile } from "./profileState.js";
import { MONTHS } from "./shelfData.js";
import { Failed, NotFound, useLoad, useNoIndex } from "./profileUi.jsx";
import { OwnMenuBar, PrivateCard, ProfileScreen, ProfileSkeleton } from "./ProfileScreen.jsx";
import { countsOf, readingNowOf, useBookcaseFeed } from "./profileData.js";

const books = count => `${count} ${count === 1 ? "book" : "books"}`;
const wait = ms => new Promise(done => setTimeout(done, ms));

// A small cover for a list row in the 2:3 frame. A book with no artwork wears its bookcloth spine; with artwork, the
// cover shows the typographic jacket while it loads. Wide enough that the jacket keeps its title.
function ListCover({ book }) {
  return <span className="bv-list-cover">{book.cover_image_url ? <BookCover book={{ ...book, authors: [] }} /> : <SpineBlock bookId={book.id} />}</span>;
}

// ---- the hub and the public page: one page, "Your bookcase" ----------------------------------------------------------------------

export function ProfileHubPage() {
  useNoIndex();
  const { profile, loading, failed, reload } = useProfile();
  const lists = useLoad(getLists);
  const feed = useBookcaseFeed(getBookcase);
  const [menuOpen, setMenuOpen] = useState(false); // opened while the page was still loading: it stays open when the page is there
  if (failed) return <section className="bv-container"><div className="bv-profile"><OwnMenuBar open={menuOpen} setOpen={setMenuOpen} /><Failed retry={reload}>We couldn’t load your profile.</Failed></div></section>;
  if (loading || !profile?.reading_since) return <section className="bv-container"><ProfileSkeleton own colour={profile?.avatar_color} menuOpen={menuOpen} setMenuOpen={setMenuOpen} /></section>;
  return <section className="bv-container"><ProfileScreen own menuOpen={menuOpen} person={profile} handle={profile.handle} counts={countsOf(profile, lists.data)} readingNow={readingNowOf(profile)}
    lists={Array.isArray(lists.data) ? lists.data : undefined} listLink={item => `/profile/lists/${item.id}`} bookcase={feed} signedIn>
    {lists.error && <Failed retry={lists.retry}>We couldn’t load your lists.</Failed>}</ProfileScreen></section>;
}

// ---- one list --------------------------------------------------------------------------------------------------

function bookStatus(book) {
  if (book.finished_month) return `Finished · ${MONTHS[Number(book.finished_month.slice(5, 7)) - 1] || ""}`.replace(/ · $/, "");
  return { owned: "Owned", want: "Want to read" }[book.status] || "";
}

const artOf = list => list.books.map(book => ({ key: book.id, url: book.cover_image_url }));

function RenameSheet({ list, open, onClose, onSave, onDelete }) {
  const [form, setForm] = useState({ name: list.name, description: list.description || "" }), [pending, setPending] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (!form.name.trim()) return;
    setPending(true);
    const saved = await onSave({ name: form.name.trim(), description: form.description.trim() || null });
    setPending(false);
    if (saved) onClose();
  }
  return <NativeDialog open={open} onClose={() => !pending && onClose()} title="Rename or delete" className="bv-profile-sheet">
    {open && <form className="bv-profile-edit" onSubmit={submit} aria-busy={pending}>
      <div className="bv-field"><label htmlFor="bv-list-name">List name</label><input id="bv-list-name" value={form.name} maxLength={80} onChange={event => setForm({ ...form, name: event.target.value })} /></div>
      <div className="bv-field"><label htmlFor="bv-list-description">Description</label><textarea id="bv-list-description" rows={3} value={form.description} maxLength={280} aria-describedby="bv-list-description-count" onChange={event => setForm({ ...form, description: event.target.value })} /><small id="bv-list-description-count">{form.description.length}/280</small></div>
      <div className="bv-sheet-actions bv-sheet-actions--pinned"><Button type="submit" disabled={pending || !form.name.trim()}>Save</Button>
        <Button variant="quiet" className="bv-danger-action" disabled={pending} onClick={onDelete}>Delete list</Button></div></form>}
  </NativeDialog>;
}

export function ProfileListPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { profile } = useProfile();
  const load = useLoad(() => getList(id));
  const [editing, setEditing] = useState(false), [renaming, setRenaming] = useState(false), [error, setError] = useState(""), [announce, setAnnounce] = useState("");
  const [confirming, setConfirming] = useState(false), [pending, setPending] = useState(false), [undo, setUndo] = useState(null);
  const [focus, setFocus] = useState(null);
  const queue = useRef(Promise.resolve());
  const rows = useRef(null), before = useRef(null), entering = useRef(null);
  const list = load.data;
  const rowOf = bookId => rows.current?.querySelector(`[data-row="${bookId}"]`);
  useEffect(() => {
    if (!focus) return;
    const buttons = [...document.querySelectorAll(`[data-move^="${focus.id}:"]`)];
    (buttons.find(button => button.dataset.move === `${focus.id}:${focus.dir}` && !button.disabled) || buttons.find(button => !button.disabled))?.focus();
  }, [focus, list?.books]);
  // A moved row slides from where it was; a restored row opens up in place.
  useLayoutEffect(() => {
    if (before.current && rows.current) {
      for (const item of rows.current.querySelectorAll("[data-row]")) {
        const from = before.current.get(item.dataset.row), distance = from === undefined ? 0 : from - item.getBoundingClientRect().top;
        if (distance) slideFrom(item, distance);
      }
      before.current = null;
    }
    if (entering.current !== null) { const item = rowOf(entering.current); entering.current = null; if (item) expand(item); }
  }, [list?.books]);
  useEffect(() => {
    if (!undo) return undefined;
    const timer = setTimeout(() => setUndo(null), 6000);
    return () => clearTimeout(timer);
  }, [undo]);
  if (load.error) return <section className="bv-container"><div className="bv-profile">{load.error.status === 404 ? <p role="alert">This list isn’t here.</p> : <Failed retry={load.retry}>We couldn’t load this list.</Failed>}<p><TextLink to="/profile"><ChevronLeft aria-hidden="true" />Your lists</TextLink></p></div></section>;
  if (!list) return <section className="bv-container" aria-busy="true"><div className="bv-profile"><p role="status" className="bv-muted">Opening your list…</p></div></section>;
  const name = profile?.display_name;
  async function change(changes) {
    setError("");
    try { await updateList(id, changes); load.set(current => ({ ...current, ...changes })); return true; } catch { setError("We couldn’t save that. Please try again."); return false; }
  }
  function move(index, delta) {
    const target = index + delta, next = [...list.books];
    if (target < 0 || target >= next.length) return;
    before.current = new Map([...rows.current.querySelectorAll("[data-row]")].map(item => [item.dataset.row, item.getBoundingClientRect().top]));
    [next[index], next[target]] = [next[target], next[index]];
    load.set(current => ({ ...current, books: next }));
    setFocus({ id: next[target].id, dir: delta < 0 ? "up" : "down" });
    setAnnounce(`${next[target].title} moved to position ${target + 1} of ${next.length}.`); setError("");
    queue.current = queue.current.then(() => orderList(id, next.map(book => book.id))).catch(() => {
      setError("We couldn’t save the new order. It has been put back."); setAnnounce(""); load.retry();
    });
  }
  async function remove(book, index) {
    setError(""); setFocus(null);
    const item = rowOf(book.id);
    const [removed] = await Promise.all([removeListBook(id, book.id).then(() => true, () => false), item ? collapse(item) : wait(0)]);
    if (!removed) { item?.getAnimations().forEach(animation => animation.cancel()); setError("We couldn’t remove that book. Please try again."); return; }
    load.set(current => ({ ...current, books: current.books.filter(entry => entry.id !== book.id) }));
    setAnnounce(`${book.title} removed from this list.`); setUndo({ book, index });
  }
  async function putBack() {
    const { book, index } = undo;
    setUndo(null);
    try {
      await queue.current;
      await addListBook(id, book.id);
      const next = list.books.filter(entry => entry.id !== book.id);
      next.splice(Math.min(index, next.length), 0, book);
      await orderList(id, next.map(entry => entry.id));
      entering.current = book.id;
      load.set(current => ({ ...current, books: next }));
      setAnnounce(`${book.title} put back in position ${next.indexOf(book) + 1}.`);
    } catch { setError("We couldn’t put that back. Please try again."); load.retry(); }
  }
  async function destroy() {
    setPending(true);
    try { await deleteList(id); navigate("/profile"); } catch { setConfirming(false); setPending(false); setError("We couldn’t delete this list. Please try again."); }
  }
  return <section className="bv-container"><div className={`bv-profile bv-profile-list${editing ? " is-editing" : ""}`}>
    <p className="bv-profile-back"><TextLink to="/profile"><ChevronLeft aria-hidden="true" />Your lists</TextLink>
      <span className="bv-profile-back-actions">{!editing && <ShareListButton list={list} name={name || (profile?.handle ? `@${profile.handle}` : "")} />}
        {editing ? <Button onClick={() => setEditing(false)}>Done</Button> : <Button variant="quiet" className="bv-link-button" onClick={() => setEditing(true)}>Edit</Button>}</span></p>
    <ListArt tall items={artOf(list)} />
    <h1>{list.name}</h1>
    {list.description && <p className="bv-profile-bio">{list.description}</p>}
    <p className="bv-muted">{books(list.books.length)}{name ? ` · by ${name}` : ""}</p>
    {editing && <p className="bv-list-rename"><Button variant="quiet" className="bv-link-button" onClick={() => setRenaming(true)}>Rename or delete</Button></p>}
    <div className="bv-visibility-block"><div className="bv-visibility">{list.is_public ? <Globe aria-hidden="true" /> : <Lock aria-hidden="true" />}
      <span>{list.is_public ? "Shared on your profile" : "Only you can see this list"}</span>
      <Button variant="quiet" className="bv-link-button bv-visibility-action" onClick={() => change({ is_public: !list.is_public })}>{list.is_public ? "Make private" : "Share on your profile"}</Button></div>
      {list.is_public && profile && !profile.profile_public && <p className="bv-help">Your profile is private, so no one can see it yet.</p>}</div>
    {error && <p className="bv-field-error" role="alert">{error}</p>}
    <p className="bv-sr-only" role="status" aria-live="polite">{announce}</p>
    {list.books.length > 0 && <ol className="bv-list-books" ref={rows}>{list.books.map((book, index) => <li key={book.id} data-row={book.id}>
      <span className="bv-list-number" aria-hidden="true">{index + 1}</span>
      <ListCover book={book} />
      <span className="bv-list-book-text"><Link to={`/book/${book.id}`}>{book.title}</Link>{bookStatus(book) && <small>{bookStatus(book)}</small>}</span>
      {editing && <span className="bv-list-controls">
        <Button variant="quiet" className="bv-icon-button" data-move={`${book.id}:up`} disabled={index === 0} aria-label={`Move ${book.title} up`} onClick={() => move(index, -1)}><ArrowUp aria-hidden="true" /></Button>
        <Button variant="quiet" className="bv-icon-button" data-move={`${book.id}:down`} disabled={index === list.books.length - 1} aria-label={`Move ${book.title} down`} onClick={() => move(index, 1)}><ArrowDown aria-hidden="true" /></Button>
        <Button variant="quiet" className="bv-icon-button" aria-label={`Remove ${book.title} from this list`} onClick={() => remove(book, index)}><X aria-hidden="true" /></Button></span>}
    </li>)}</ol>}
    <p className="bv-list-add"><TextLink to="/my-books"><Plus aria-hidden="true" />Add a book</TextLink></p>
    <p className="bv-help">Add books from My Books or any book page.</p>
    {undo && <div className="bv-undo-toast" role="status"><span>Removed {undo.book.title}.</span><Button variant="quiet" className="bv-inline-action" onClick={putBack}>Undo</Button></div>}
    <RenameSheet key={`${list.name}|${list.description}`} list={list} open={renaming} onClose={() => setRenaming(false)} onSave={change} onDelete={() => { setRenaming(false); setConfirming(true); }} />
    <NativeDialog open={confirming} onClose={() => !pending && setConfirming(false)} title="Delete this list?">
      <p>Delete this list? The books stay in your library.</p>
      <div className="bv-form-actions"><Button disabled={pending} onClick={destroy}>{pending ? "Deleting…" : "Delete list"}</Button><Button variant="quiet" disabled={pending} onClick={() => setConfirming(false)}>Cancel</Button></div>
    </NativeDialog>
  </div></section>;
}

// ---- public pages ----------------------------------------------------------------------------------------------

function GuestLine() {
  const auth = useAuth();
  if (auth.isLoading || auth.isAuthenticated) return null;
  return <aside className="bv-profile-join"><TextLink to="/register?ref=share">Start your own shelf</TextLink></aside>;
}

export function PublicProfilePage({ handle: given, notFound }) {
  useNoIndex();
  const params = useParams(), handle = given || params.handle, auth = useAuth();
  const load = useLoad(() => getPublicProfile(handle));
  if (load.error) return load.error.status === 404 ? <NotFound page={notFound} /> : <section className="bv-container"><div className="bv-profile"><Failed retry={load.retry}>We couldn’t load this profile.</Failed></div></section>;
  const page = load.data;
  if (!page) return <section className="bv-container"><ProfileSkeleton /></section>;
  if (page.private) return <section className="bv-container"><PrivateCard person={page} handle={page.handle || handle} signedIn={auth.isAuthenticated} /></section>;
  return <section className="bv-container"><PublicBody page={page} handle={handle} signedIn={auth.isAuthenticated} /></section>;
}

// Mounted once the page has arrived, so the bookcase starts from the first 30 books that came with it.
function PublicBody({ page, handle, signedIn }) {
  const feed = useBookcaseFeed(offset => getPublicBookcase(handle, offset), page.bookcase || { books: [], total: 0 });
  return <ProfileScreen person={page} handle={handle} counts={countsOf(page, page.lists)} readingNow={readingNowOf(page)} lists={page.lists || []}
    listLink={item => `/u/${handle}/lists/${item.id}`} bookcase={feed} signedIn={signedIn} />;
}

export function PublicListPage({ notFound }) {
  const { handle, id } = useParams();
  const load = useLoad(() => getPublicList(handle, id));
  if (load.error) return load.error.status === 404 ? <NotFound page={notFound} /> : <section className="bv-container"><div className="bv-profile"><Failed retry={load.retry}>We couldn’t load this list.</Failed></div></section>;
  if (!load.data) return <section className="bv-container" aria-busy="true"><div className="bv-profile"><p role="status" className="bv-muted">Opening list…</p></div></section>;
  const list = load.data;
  return <section className="bv-container"><div className="bv-profile bv-profile-list">
    <p className="bv-profile-back"><TextLink to={`/u/${handle}`}><ChevronLeft aria-hidden="true" />{list.owner.display_name || `@${handle}`}</TextLink>
      <ShareListButton list={list} name={list.owner.display_name || `@${handle}`} /></p>
    <ListArt tall items={artOf(list)} />
    <h1>{list.name}</h1>
    {list.description && <p className="bv-profile-bio">{list.description}</p>}
    <p className="bv-muted">{books(list.books.length)} · by {list.owner.display_name || `@${handle}`}</p>
    {list.books.length > 0 && <ol className="bv-list-books">{list.books.map((book, index) => <li key={book.id}>
      <span className="bv-list-number" aria-hidden="true">{index + 1}</span>
      <ListCover book={book} />
      <span className="bv-list-book-text"><Link to={`/book/${book.id}`}>{book.title}</Link>{book.authors?.length > 0 && <small><AuthorLinks names={book.authors} ids={book.author_ids} /></small>}</span></li>)}</ol>}
    <GuestLine />
  </div></section>;
}

// ---- the one-time sheet ----------------------------------------------------------------------------------------

// Closing the sheet counts as "not now". The answer is also kept in this browser, so it stays closed on the next page and on
// reload even if saving it to the profile failed or is slow.
const PROMPT_KEY = "bv-profile-prompt-answered";
const promptAnswered = () => { try { return localStorage.getItem(PROMPT_KEY) === "1"; } catch { return false; } };
const rememberAnswer = () => { try { localStorage.setItem(PROMPT_KEY, "1"); } catch { /* private mode */ } };

export function ProfilePrompt() {
  const { profile, save } = useProfile();
  const reader = useReader();
  const location = useLocation();
  const [asking, setAsking] = useState(false), [handle, setHandle] = useState(""), [error, setError] = useState(""), [pending, setPending] = useState(false);
  const [dismissed, setDismissed] = useState(promptAnswered);
  const quiet = ["/login", "/register", "/forgot-password", "/reset-password"].includes(location.pathname) || location.pathname.startsWith("/my-books/import") || location.pathname === "/welcome" || location.pathname.startsWith("/c/") || location.pathname === "/clubs" || location.pathname.startsWith("/clubs/") || Boolean(reader.gate);
  // Only after the reader's first finished book: never on the first visit after onboarding or joining a club.
  const auth = useAuth(), due = Boolean(profile?.show_prompt) && !dismissed && !quiet && auth.isAuthenticated;
  const finished = useRequest(() => getLibraryPage({ facet: "finished", sort: "added", limit: "1" }), `finished-any:${auth.sessionGeneration}:${location.pathname}`, due);
  const open = due && (finished.data?.total ?? 0) > 0;
  async function finish(changes) {
    setPending(true); setError("");
    try { await save({ ...changes, prompted: true }); rememberAnswer(); setDismissed(true); } catch (requestError) {
      if (changes.profile_public) { setError(saveMessage(requestError)); setPending(false); return; }
      rememberAnswer(); setDismissed(true);
    }
    setPending(false);
  }
  function makePublic(event) {
    event.preventDefault();
    if (profile.handle) { finish({ profile_public: true }); return; }
    if (!asking) { setAsking(true); return; }
    if (!HANDLE.test(handle)) { setError(HANDLE_ERROR); return; }
    finish({ handle, profile_public: true });
  }
  return <NativeDialog open={open} onClose={() => !pending && finish({})} title="Let friends find you?" className="bv-profile-sheet" focusTitle>
    <p>A public profile lets people see your reading year and the lists you choose to share.</p>
    <SheetFacts />
    {asking && <form onSubmit={makePublic}><HandleField id="bv-sheet-handle" value={handle} error={error} onChange={setHandle} /></form>}
    {error && !asking && <p className="bv-field-error" role="alert">{error}</p>}
    <div className="bv-sheet-actions"><Button disabled={pending} className="bv-full-width" onClick={() => finish({})}>Keep my profile private</Button>
      <Button variant="secondary" disabled={pending} className="bv-full-width" onClick={makePublic}>Make it public</Button></div>
    <p className="bv-help">You can change this any time from your profile.</p>
  </NativeDialog>;
}
