import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { Check, ChevronLeft } from "lucide-react";
import { workspaceKey } from "../../api/earlyStart.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { createPrivateEntry, createReadingAttempt, ensureLibraryBook, findPrivateMatches, getReadingAttempt, getReadingWorkspace, lookupLibraryBooks, updateLibraryEntry, updateReadingAttempt } from "../../api/reading.js";
import { Button, ButtonLink, Cover, Empty, ListRow, ListRows, Loading, Menu, Sheet, TextField } from "../blocks/index.js";
import { EnglishTitle, PageFrame } from "../ui-v2/primitives.jsx";
import AuthorLinks from "../ui-v2/AuthorLinks.jsx";
import AddToList from "../profile/AddToList.jsx";
import { useBookcaseItems } from "../profile/useBookcase.js";
import { usableTint } from "../ui-v2/coverTint.js";
import { useDocumentTitle, useRequest } from "../ui-v2/data.js";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import { ReadingRemovalDialog } from "./ReadingDataControls.jsx";
import WithClub, { clubWithBook, useMyClubs } from "../clubs/WithClub.jsx";
import { useReadingLending } from "../lending/ReadingLending.jsx";
import { localToday } from "./localToday.js";
import ImportedSources from "./imports/ImportedSources.jsx";
import { SlowReadingNotice } from "./ReadingCards.jsx";
import { editionOptions } from "./editionLabels.js";
import { ReadingBookDetails } from "./ReadingBookContext.jsx";
import PageBox from "./PageBox.jsx";
import ReadingReaction from "./ReadingReaction.jsx";
import UpNextCard from "./UpNextCard.jsx";
import { useReadingPin } from "./useReadingPin.js";
import ReadingJournal, { ProgressArea, ReadingNotes } from "./ReadingJournal.jsx";
import "../../styles/ui-v2/reading-page.css";
import ReadingEditor from "./ReadingEditors.jsx";
import { draftKey, useReadingDrafts } from "./readingDraftState.js";
import { useReader } from "../ui-v2/readerState.js";
import { useLibraryNavigation } from "./libraryNavigationState.js";

const displayBook = entry => entry.book || { title: entry.private_title, cover_image_url: entry.private_catalogue?.cover_image_url, authors: entry.private_author ? [{ name: entry.private_author }] : [] };
const STATE_WORD = { reading: "Reading", paused: "Paused", finished: "Finished", dnf: "Stopped" };

export function ReadingGate({ children, title }) {
  const library = useUserBooks();
  if (library.loading) return title ? <PageFrame title={title} /> : <section className="bv-container bvr-single"><Loading covers={1} lines={2} /></section>;
  if (library.error) return <section className="bv-container bvr-single"><Empty error page title="Your reading couldn’t load." onRetry={library.retryLoad}>Your saved reading is unchanged.</Empty></section>;
  if (!library.readingActions) return <Navigate to="/my-books" replace />;
  return children;
}

export { default as ReadingHomePage } from "./home/HomePage.jsx";

// The bar: "My Books" back on the left, and the page's ⋯ on the right.
// The workspace entry's book can come back without a cover the library entry already had.
const withSeedCover = (book, seed) => !book || book.cover_image_url || !seed?.book?.cover_image_url ? book : { ...book, cover_image_url: seed.book.cover_image_url, cover_color: book.cover_color ?? seed.book.cover_color };

function Bar({ to, state, menu }) {
  return <div className="bvr-bar"><ButtonLink kind="text" className="bvr-back" to={to} state={state} aria-label="Back to My Books"><ChevronLeft aria-hidden="true" />My Books</ButtonLink>{menu}</div>;
}

function RereadDialog({ entry, editionId, onClose, onSaved }) {
  const library = useUserBooks(), command = useReadingCommand();
  const identity = useRef(crypto.randomUUID());
  const startedOn = useRef(localToday());
  return <Sheet open onClose={() => { if (!command.pending) onClose(); }} title="Start a new reading?"
    primary={{ label: command.pending ? "Starting…" : "Start a new reading", busy: command.pending, props: { disabled: library.readOnly, onClick: () => command.run(() => createReadingAttempt(identity.current, {
      entry_id: entry.id, expected_version: entry.version, state: "reading", started_on: startedOn.current, ...(editionId ? { edition_id: Number(editionId) } : {}),
    }), onSaved) } }}>
    <div className="bvr-sheet-body"><p><strong>{displayBook(entry).title}</strong></p><p>This starts a new reading of this book. Your earlier dates, notes and progress stay in history.</p>
      <p>To continue the same reading, cancel and choose Mark as reading instead.</p>
      {command.error && <p role="alert" className="bvr-error">{command.error}</p>}</div>
  </Sheet>;
}

export function ReadingWorkspacePage() {
  const { entryId } = useParams();
  const location = useLocation();
  const navigation = useLibraryNavigation();
  const libraryView = navigation.get(location.state?.libraryReturn);
  const auth = useAuth(), library = useUserBooks();
  const reader = useReader(), clubs = useMyClubs();
  const request = useRequest(() => getReadingWorkspace(entryId), workspaceKey(auth.sessionGeneration, entryId, library.revision));
  const command = useReadingCommand();
  const intent = useRef(null);
  const [editing, setEditing] = useState(null);
  const { drafts, change: changeDraft } = useReadingDrafts();
  const [lastWorkspace, setLastWorkspace] = useState(null);
  const workspaceSession = `${auth.sessionGeneration}:${entryId}`;
  if (request.data && (lastWorkspace?.key !== workspaceSession || lastWorkspace.data !== request.data)) setLastWorkspace({ key: workspaceSession, data: request.data });
  const workspace = request.data || (lastWorkspace?.key === workspaceSession ? lastWorkspace.data : null);
  // Opened from My Books or Home: the entry already known there draws the book's identity before the workspace request returns.
  const seed = String(location.state?.entry?.id) === String(entryId) ? location.state.entry : null;
  const [aboutOpen, setAboutOpen] = useState(false), [listOpen, setListOpen] = useState(false);
  const [removal, setRemoval] = useState(null);
  const [reread, setReread] = useState(null);
  const [finishNotice, setFinishNotice] = useState(null);
  const [seenVersion, setSeenVersion] = useState({ key: "", version: 0 });
  const [status, setStatus] = useState("");
  const minVersion = seenVersion.key === workspaceSession ? seenVersion.version : 0;
  const finishHeading = useRef(null);
  const loadingNode = useRef(null), errorNode = useRef(null), restoreHeadingFocus = useRef(false);
  const completeFocus = useCallback(node => {
    if (!node) return;
    const restore = restoreHeadingFocus.current;
    restoreHeadingFocus.current = false;
    // The page's own title when it has one; otherwise the loading region itself, so focus is never lost while the reading loads.
    const heading = node.querySelector("h1") || (node.dataset.focusable ? node : null);
    if (restore && heading) { heading.setAttribute("tabindex", "-1"); heading.focus({ preventScroll: true }); }
  }, []);
  const trackLoading = useCallback(node => {
    if (!node && loadingNode.current) restoreHeadingFocus.current = loadingNode.current.contains(document.activeElement);
    loadingNode.current = node; completeFocus(node);
  }, [completeFocus]);
  const trackError = useCallback(node => {
    if (!node && errorNode.current?.contains(document.activeElement)) restoreHeadingFocus.current = true;
    errorNode.current = node;
  }, []);
  const statusWord = useRef(null);
  const [editionId, setEditionId] = useState("");
  const closeEditor = () => setEditing(null);
  function accept(result) {
    if (editing) {
      changeDraft(editing.key, null);
      reader.announce(result.attempt?.state !== editing.attempt?.state ? "Reading updated." : editing.kind === "progress" ? "Progress saved." : "Save reason saved.");
    }
    if (result.entry?.version) setSeenVersion(seen => ({ key: workspaceSession, version: Math.max(seen.key === workspaceSession ? seen.version : 0, result.entry.version) }));
    library.readingChanged(result.entry); closeEditor(); intent.current = null;
    if (result.attempt && !["finished", "dnf"].includes(result.attempt.state)) setFinishNotice(null);
  }
  function create(entry, state = "reading") {
    const key = `${entry.id}:${state}`;
    // Only a live start is dated, and the day is fixed with the intent so a retry sends the same body.
    if (intent.current?.key !== key) intent.current = { key, id: crypto.randomUUID(), startedOn: state === "reading" ? localToday() : null };
    command.run(() => createReadingAttempt(intent.current.id, { entry_id: entry.id, expected_version: entry.version, state,
      ...(intent.current.startedOn ? { started_on: intent.current.startedOn } : {}),
      ...(editionId ? { edition_id: Number(editionId) } : {}) }), accept);
  }
  function acceptReadingAction(result, message) {
    const focused = document.activeElement;
    accept(result); reader.announce(message);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement === focused) statusWord.current?.focus({ preventScroll: true });
    });
  }
  const entry = workspace?.entry, attempt = workspace?.current_attempt;
  // The saved state of this book, for the controls that go by it (Pin to Up next), when the page is opened directly.
  const { rememberEntries } = library;
  useEffect(() => { if (entry?.book_id) rememberEntries([entry]); }, [entry, rememberEntries]);
  const book = entry ? withSeedCover(displayBook(entry), seed) : null, terminal = attempt && ["finished", "dnf"].includes(attempt.state);
  const selected = editing?.attempt;
  useDocumentTitle(book?.title);
  function openDraft(kind, selectedAttempt, savedEntry = entry) {
    const key = draftKey(entryId, kind, selectedAttempt?.id);
    setEditing({ ...(drafts[key] || { kind, attempt: selectedAttempt, entry: savedEntry, version: savedEntry.version }), key });
  }
  const onEdit = (kind, selectedAttempt) => { if (kind === "save_note") openDraft("save_note"); else openDraft("progress", selectedAttempt); };
  const editor = editing && <ReadingEditor key={editing.key} draft={editing} historical={selected && (selected.id !== attempt?.id || terminal)}
    canReopen={editing.kind === "progress" && ["finished", "dnf"].includes(selected.state) && selected.id !== attempt?.id && (!attempt || terminal)}
    readOnly={library.readOnly || command.pending} onChange={value => changeDraft(editing.key, value)} onSaved={accept} onClose={closeEditor}
    onRemove={library.privacyControls && editing.kind === "progress" && selected && selected.id !== attempt?.id ? () => { const target = selected; closeEditor(); setRemoval({ entry, attempt: target }); } : undefined}
    onReload={() => {
      // Only this explicit recovery action replaces a stale draft/version.
      const key = editing.key, kind = editing.kind;
      command.run(() => kind === "save_note" ? getReadingWorkspace(entryId) : getReadingAttempt(selected.id), result => { changeDraft(key, null); closeEditor(); library.readingChanged(result.entry); });
    }} />;
  const loaded = Boolean(entry);
  // The moment belongs to this session's own Finish or Stop, and only while that attempt still has that state.
  const moment = finishNotice?.generation === auth.sessionGeneration &&
    (!request.data || (attempt?.id === finishNotice.id && attempt.state === finishNotice.state)) ? finishNotice : null;
  const blocked = library.readOnly || command.pending || Boolean(reread);
  function changeState(state) {
    let ended_on;
    if (state === "finished" || state === "dnf") {
      const today = localToday();
      ended_on = attempt.started_on && attempt.started_on > today ? attempt.started_on : today;
    }
    command.run(() => updateReadingAttempt(attempt.id, { expected_version: entry.version, state, ...(ended_on ? { ended_on } : {}) }), result => {
      accept(result);
      if (["finished", "dnf"].includes(state)) setFinishNotice({ id: result.attempt.id, title: book.title, generation: auth.sessionGeneration, state, ask: !result.attempt.reaction });
    });
  }
  const markAsReading = () => command.run(() => updateReadingAttempt(attempt.id, { expected_version: entry.version, state: "reading" }), result => acceptReadingAction(result, "Marked as reading. Your reading history is kept."));
  const toggleShelf = flag => command.run(async () => ({ entry: await updateLibraryEntry(entry.id, { [flag]: !entry[flag], expected_version: entry.version }) }), result => library.readingChanged(result.entry));
  const momentId = moment?.id;
  // The heading mounts once the finished reading is back from the server, so focus waits for it.
  useEffect(() => { if (momentId && terminal) finishHeading.current?.focus(); }, [momentId, terminal]);
  const pin = useReadingPin(entry, setStatus);
  const lending = useReadingLending({ entry, book: entry ? { title: book.title, cover_image_url: book.cover_image_url || null, authors: book.authors || [] } : null });
  const readTo = (() => {
    const next = clubWithBook(clubs, entry?.book_id)?.next_checkpoint, total = attempt?.total_pages;
    if (!next || next.value == null) return undefined;
    const percent = next.unit === "percent" ? next.value : total ? next.value / total * 100 : null;
    return percent == null ? undefined : Math.min(100, Math.max(0, percent));
  })();
  const bookcase = useBookcaseItems(entry?.book_id, Boolean(entry), setStatus);
  const menuItems = entry ? [pin.item, ...lending.items,
    entry.book_id && { id: "list", label: "Add to a list", onSelect: () => setListOpen(true) },
    ...bookcase,
    attempt && { id: "dates", label: "Edit dates and page count", onSelect: () => openDraft("progress", attempt) },
    terminal && { id: "reread", label: "Read it again", onSelect: () => { if (!blocked) setReread({ entry, editionId }); } },
    terminal && { id: "mark", label: "Mark as reading", onSelect: () => { if (!blocked) markAsReading(); } },
    library.privacyControls && { id: "remove", label: "Remove from My Books", danger: true, onSelect: () => setRemoval({ entry }) }].filter(Boolean) : [];
  const word = attempt ? STATE_WORD[attempt.state] : entry?.is_wanted ? "Want to read" : "Not started";
  const tint = usableTint(book?.cover_color ?? seed?.book?.cover_color);
  const identity = (shown, ref, key) => { const info = shown === entry ? withSeedCover(displayBook(shown), seed) : displayBook(shown); return <div key={key} ref={ref} className="bvr-id" aria-busy={key === "seed" || undefined}>
    <Cover book={info} size="l" priority />
    <div className="bvr-name"><h1 id="bv-reading-book-title" tabIndex={-1}>{info.title}</h1><EnglishTitle book={info} /><p className="bvr-author"><AuthorLinks authors={info.authors} primary /></p><WithClub club={clubWithBook(clubs, shown.book_id ?? info.id)} />
      {key === "entry" && <p className="bvr-state" tabIndex={-1} ref={statusWord}>{word}</p>}</div>
  </div>; };
  const back = <Bar to={libraryView?.href || "/my-books"} state={libraryView ? { libraryPrevious: libraryView.previous, libraryLoaded: libraryView.loaded, libraryScroll: libraryView.scroll } : null}
    menu={entry && !library.readOnly && menuItems.length > 0 ? <Menu label={`Options for ${book.title}`} title={book.title} items={menuItems} /> : null} />;
  const reading = attempt && !terminal;
  const finish = <Button kind="text" disabled={blocked} onClick={() => changeState("finished")}>Finish book</Button>;
  return <section className="bv-container bvr-page" style={tint ? { "--bvr-wash": tint } : undefined}>
    <div className="bvr-hero">
      {back}
      {entry ? identity(entry, completeFocus, "entry") : request.loading && seed ? identity(seed, trackLoading, "seed") : null}
    </div>
    {!entry && request.loading && !seed && <div className="bvr-loading" ref={trackLoading} data-focusable="true" aria-busy="true"><Loading covers={1} lines={2} label="Loading your reading…" /></div>}
    {!entry && !request.loading && <div ref={trackError} className="bvr-error-page"><Empty error page title="This reading couldn’t load." onRetry={() => { restoreHeadingFocus.current = true; request.retry(); }}>It may have been removed, or the server may need a moment.</Empty></div>}
    {(entry || (request.loading && seed)) && <div className="bvr-main">
      <SlowReadingNotice loading={request.loading} />
      {!entry && <Loading lines={3} />}
      {library.readOnly && <p role="status" className="bvr-notice">Your reading is available to read. Changes are temporarily paused.</p>}
      <p role="status" className="bvr-status">{status}</p>
      {pin.error && <p role="alert" className="bvr-error">{pin.error}</p>}
      {entry && <>
        {reading && <div className="bvr-progress-area">
          <ProgressArea attempt={attempt} days={workspace?.progress_days} title={book.title} readTo={readTo} />
          {attempt.state === "reading" ? <>
            {!library.readOnly && <PageBox key={attempt.id} entry={entry} attempt={attempt} minVersion={minVersion} readOnly={library.readOnly} onSaved={accept}
              onFinished={result => { accept(result); setFinishNotice({ id: result.attempt.id, title: book.title, generation: auth.sessionGeneration, state: "finished", ask: !result.attempt.reaction }); }} />}
            {!library.readOnly && <div className="bvr-quiet" role="group" aria-label="Reading actions">{finish}<Button kind="text" disabled={blocked} onClick={() => changeState("paused")}>Pause reading</Button></div>}
          </> : !library.readOnly && <div className="bvr-start"><Button kind="primary" full disabled={blocked} onClick={() => changeState("reading")}>Resume reading</Button><div className="bvr-quiet" role="group" aria-label="Reading actions">{finish}</div></div>}
        </div>}
        {!attempt && !library.readOnly && <div className="bvr-start" role="group" aria-label="Reading actions"><Button kind="primary" full disabled={blocked} onClick={() => create(entry)}>Start reading</Button>
          <div className="bvr-quiet">{[["is_owned", "I own it"], ["is_wanted", "Want to read"]].map(([flag, text]) => <Button key={flag} kind="text" aria-pressed={Boolean(entry[flag])} disabled={blocked} onClick={() => toggleShelf(flag)}>{entry[flag] && <Check aria-hidden="true" />}{text}</Button>)}</div></div>}
        {terminal && <div className="bvr-progress-area">
          <ReadingReaction key={attempt.id} entry={entry} attempt={attempt} readOnly={library.readOnly} minVersion={minVersion} onSaved={accept} headingRef={moment ? finishHeading : undefined} />
          {moment?.state === "finished" && library.nextRead && <UpNextCard key={`${auth.sessionGeneration}:${entryId}`} currentEntryId={entry.id} enabled />}
        </div>}
        {command.error && <p role="alert" className="bvr-notice">{command.error} <Button kind="text" onClick={request.retry}>Reload current reading</Button></p>}
        {request.error && <p role="alert" className="bvr-notice">Your reading couldn’t refresh. <Button kind="text" onClick={request.retry}>Try again</Button></p>}
        {attempt && <ReadingNotes key={attempt.id} attempt={attempt} readOnly={library.readOnly} onChanged={() => library.readingChanged()} />}
        <ReadingJournal entry={entry} attempt={attempt} entryId={entryId} workspace={workspace} visible={loaded} readOnly={library.readOnly} onEdit={onEdit} />
        {lending.node}
        <section className="bvr-section" aria-labelledby="bv-about-title"><div className="bvr-head"><h2 id="bv-about-title">About this book</h2></div>
          <ListRows><ListRow title="Details, editions, page count" chevron onClick={() => setAboutOpen(true)} /></ListRows></section>
      </>}
    </div>}
    {entry && aboutOpen && <Sheet open onClose={() => setAboutOpen(false)} title="About this book" width="list" cancelLabel="Close">
      <div className="bvr-sheet-body">
        <ReadingBookDetails key={entry.book_id || `private:${entry.id}`} bookId={entry.book_id} description={entry.private_description} entryId={entry.id} />
        {!library.readOnly && <ListRows>
          <ListRow title="I own it" toggle={{ checked: Boolean(entry.is_owned), busy: command.pending, onChange: () => toggleShelf("is_owned") }} />
          <ListRow title="Want to read" toggle={{ checked: Boolean(entry.is_wanted), busy: command.pending, onChange: () => toggleShelf("is_wanted") }} />
        </ListRows>}
        {workspace?.imported_sources_count > 0 && <ImportedSources key={`${auth.sessionGeneration}:${entry.id}`} entryId={entry.id} count={workspace.imported_sources_count} />}
        {!library.readOnly && <div className="bvr-manage">
          {attempt && !terminal && <Button kind="text" disabled={blocked} onClick={() => { setAboutOpen(false); changeState("dnf"); }}>Stop reading this book</Button>}
          {(!attempt || terminal) && workspace.editions.length > 0 && <div className="bvr-edition"><label className="bvb-field-label" htmlFor="reading-edition">Which copy are you reading? (optional)</label><select id="reading-edition" value={editionId} onChange={event => { setEditionId(event.target.value); intent.current = null; }}><option value="">The standard edition</option>{editionOptions(workspace.editions).map(edition => <option key={edition.id} value={edition.id}>{edition.label}</option>)}</select></div>}
          {(!attempt || terminal) && <><Button kind="text" disabled={blocked} onClick={() => { setAboutOpen(false); create(entry, "finished"); }}>Log an earlier read I finished</Button><Button kind="text" disabled={blocked} onClick={() => { setAboutOpen(false); create(entry, "dnf"); }}>Log an earlier read I stopped</Button></>}
          {library.privacyControls && attempt && <Button kind="text" tone="danger" disabled={command.pending || Boolean(editing) || Boolean(removal)} onClick={() => { setAboutOpen(false); setRemoval({ entry, attempt }); }}>Delete this reading</Button>}
        </div>}
      </div>
    </Sheet>}
    {entry?.book_id && listOpen && <Sheet open onClose={() => setListOpen(false)} title="Add to a list" cancelLabel="Close"><AddToList book={{ id: entry.book_id, title: book.title }} menu onChange={setStatus} onClose={() => setListOpen(false)} /></Sheet>}
    {editor}
    {lending.sheets}
    {removal && <ReadingRemovalDialog key={removal.attempt?.id || removal.entry.id} entry={removal.entry} attempt={removal.attempt} onClose={() => setRemoval(null)} onRemoved={() => { setRemoval(null); request.retry(); }} />}
    {reread && <RereadDialog {...reread} onClose={() => setReread(null)} onSaved={result => { acceptReadingAction(result, "New reading started. Your earlier readings are kept in history."); setReread(null); }} />}
  </section>;
}

export function PrivateBookPage() {
  const go = useNavigate(), library = useUserBooks(), command = useReadingCommand();
  const location = useLocation(), navigation = useLibraryNavigation();
  const prefill = navigation.getManualBook(location.state?.manualBook);
  const [title, setTitle] = useState(prefill?.title || ""), [author, setAuthor] = useState(prefill?.author || ""), [matches, setMatches] = useState(null), [catalogue, setCatalogue] = useState(null);
  const intent = useRef(null);
  // `confirmed`: the reader has seen the matches in their own library. `confirmPrivate`: they have seen the catalogue's book too, and want their own copy.
  function submit(confirmed = false, confirmPrivate = false) {
    const values = { title: title.trim(), author: author.trim() || null };
    const key = JSON.stringify(values);
    if (intent.current?.key !== key) intent.current = { key, id: crypto.randomUUID() };
    command.run(async assertCurrent => {
      if (!confirmed) { const found = await findPrivateMatches(values.title); assertCurrent(); if (found.items.length) return { matches: found.items }; }
      assertCurrent();
      try { return { entry: await createPrivateEntry({ ...values, request_id: intent.current.id, ...(confirmPrivate ? { confirm_private: true } : {}) }) }; }
      catch (failure) {
        // The catalogue has a book this title most likely means: ask "Is it this one?" before making a private copy.
        if (failure?.status === 409 && failure.detail?.code === "catalogue_match" && failure.detail.matches?.length) return { catalogue: failure.detail.matches };
        throw failure;
      }
    }, result => {
      if (result.matches) { setCatalogue(null); setMatches(result.matches); }
      else if (result.catalogue) { setMatches(null); setCatalogue(result.catalogue); }
      else { library.readingChanged(result.entry); go(`/my-books/${result.entry.id}`); }
    });
  }
  // Yes: the catalogue's own book goes into the library by the usual save path, not a private copy.
  const addCatalogue = book => command.run(async assertCurrent => { const saved = await ensureLibraryBook(book.id, { is_wanted: true }); assertCurrent(); return saved; },
    saved => { library.readingChanged(saved); go(`/my-books/${saved.id}`); });
  return <section className="bv-container bvr-single">
    <div className="bvr-bar"><ButtonLink kind="text" className="bvr-back" to="/my-books" aria-label="Back to My Books"><ChevronLeft aria-hidden="true" />My Books</ButtonLink></div>
    <div className="bvr-private">
      <div><h1 className="bvr-title">Add a book</h1><p className="bvr-sub">This book stays private to your library.</p></div>
      {library.libraryImport && !library.readOnly && <p className="bvr-notice">Importing lots of books? <ButtonLink kind="text" to="/my-books/import">Import from Goodreads or StoryGraph</ButtonLink></p>}
      {library.readOnly && <p role="status" className="bvr-notice">Your library is available to read. Changes are temporarily paused.</p>}
      <form className="bvr-private" onSubmit={event => { event.preventDefault(); submit(); }}><fieldset disabled={library.readOnly || command.pending}><legend className="bv-sr-only">Book details</legend>
        <TextField label="Title" required maxLength={500} value={title} onChange={event => { setTitle(event.target.value); setMatches(null); setCatalogue(null); }} />
        <TextField label="Author (optional)" maxLength={500} value={author} onChange={event => { setAuthor(event.target.value); setMatches(null); setCatalogue(null); }} />
        <Button kind="primary" type="submit" busy={command.pending}>{command.pending ? "Checking…" : "Add a book"}</Button></fieldset></form>
      {matches && <section className="bvr-notice" aria-labelledby="bvr-matches"><h2 id="bvr-matches" className="bvr-matches">A title like this is already in your library.</h2><p>Names are not identities. Open an existing entry, or create a separate one if this is a different book.</p>
        <ListRows>{matches.map(entry => <ListRow key={entry.id} to={`/my-books/${entry.id}`} chevron title={entry.private_title} detail={entry.private_author || undefined} />)}</ListRows>
        <Button kind="secondary" disabled={library.readOnly || command.pending} onClick={() => submit(true)}>Create a separate private book</Button></section>}
      {catalogue && <section className="bvr-notice" aria-labelledby="bvr-catalogue"><h2 id="bvr-catalogue" className="bvr-matches">Is it this one?</h2>
        <ListRows>{catalogue.map(book => { const detail = [(book.authors || []).join(", "), book.year].filter(Boolean).join(" · ") || undefined; const lead = <Cover book={{ title: book.title, cover_image_url: book.cover_url, authors: (book.authors || []).map(name => ({ name })) }} size="xs" />;
          return catalogue.length === 1 ? <ListRow key={book.id} lead={lead} title={book.title} detail={detail} action={<span />} />
            : <ListRow key={book.id} lead={lead} title={book.title} detail={detail} chevron onClick={() => addCatalogue(book)} />; })}</ListRows>
        {catalogue.length === 1 && <Button kind="primary" disabled={library.readOnly || command.pending} onClick={() => addCatalogue(catalogue[0])}>Yes, add this one</Button>}
        <Button kind="text" disabled={library.readOnly || command.pending} onClick={() => submit(true, true)}>No, add my own copy</Button>
        <p className="bvr-sub">This book stays private to your library.</p></section>}
      {command.error && <p role="alert" className="bvr-error">{command.error}</p>}
      {prefill?.returnTo?.startsWith("/browse?") && <div><ButtonLink kind="text" to={prefill.returnTo}>Back to search</ButtonLink></div>}
    </div>
  </section>;
}

// Explicit deep links preserve a guest's start intent through authentication.
// Off/old backends are gated before this component can issue any command.
export function StartReadingPage() {
  const { bookId } = useParams();
  const go = useNavigate(), library = useUserBooks(), command = useReadingCommand(
    "We couldn’t confirm your reading started. Please try again.",
    { conflictMessage: "Your library changed while we were starting this reading. Check its current state and try again." });
  const identity = useRef(crypto.randomUUID());
  const startedOn = useRef(localToday());
  const started = useRef(false);
  const begin = () => command.run(async assertCurrent => {
    await library.waitForBookWrites(Number(bookId));
    assertCurrent();
    const lookup = (await lookupLibraryBooks([Number(bookId)])).items[0];
    assertCurrent();
    let workspace;
    if (lookup.entry_id) workspace = await getReadingWorkspace(lookup.entry_id);
    else {
      const saved = await ensureLibraryBook(Number(bookId), { is_wanted: false });
      assertCurrent();
      workspace = await getReadingWorkspace(saved.id);
    }
    assertCurrent();
    const entry = workspace.entry;
    // A deep link opens existing history; only an explicit Start again in the
    // workspace may create a reread of an already recorded book.
    if (workspace.current_attempt) return { entry };
    return createReadingAttempt(identity.current, { entry_id: entry.id, expected_version: entry.version, started_via: "discovery", started_on: startedOn.current });
  }, result => { library.readingChanged(result.entry); go(`/my-books/${result.entry.id}`, { replace: true }); });
  const beginCurrent = useEffectEvent(begin);
  useEffect(() => { if (!started.current && !library.readOnly) { started.current = true; beginCurrent(); } }, [library.readOnly]);
  return <section className="bv-container bvr-single">
    <div className="bvr-bar"><ButtonLink kind="text" className="bvr-back" to="/my-books" aria-label="Back to My Books"><ChevronLeft aria-hidden="true" />My Books</ButtonLink></div>
    {library.readOnly ? <Empty page title="Reading changes are paused." />
      : command.error ? <Empty error page title="We couldn’t confirm your reading started." onRetry={begin}>{command.error}</Empty>
      : <Loading covers={1} lines={2} label="Opening your reading…" />}
  </section>;
}
