import { useEffect, useRef, useState } from "react";
import { addClubBook, createClub, createInvite, getInviteByCode, listInvites, revokeInvite, suggestBook, updateClub } from "../../api/clubs.js";
import { getBookSuggestions } from "../../api/suggest.js";
import { getLibraryPage } from "../../api/reading.js";
import { ChevronLeft } from "lucide-react";
import { Avatar, Button, ChipChoiceGroup, Cover, Empty, ListRow, ListRows, Loading, Sheet, TextField } from "../blocks/index.js";
import { colourFor } from "./clubPeople.js";
import { localToday } from "../reading/localToday.js";
import { BACK, ADD_A_BOOK, ADD_PAST_BOOKS, ADD_TO_CLUB, ADD, CHOOSE_WHO_RUNS, FROM_YOUR_SHELVES, LEAVE_AND_HAND_OVER, ROLE_ADMIN, INVITE_CODE, OWNED, SUGGEST_A_BOOK, WANT_TO_READ, CLUB_SIZE, LINK_COPIED, READ_IT_NEXT, READ_IT_NOW, SAVE, SHARE_INVITE_LINK, SIZE_HELP, START_HELP, STOP_THIS_LINK, inviteLine, sizeLabel } from "./clubCopy.js";
import "../../styles/ui-v2/club-bits.css";
import { useClubName } from "./ClubNameSheet.jsx";
import { NEED_MORE } from "../billing/billingCopy.js";
import { CLUB_COLORS, clubColor, codeOf, shortDate } from "./clubFormat.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// Leave club and Remove from club ask first: these are the two things that need a new invite to undo.
// `text` may be a sentence with a link in it; `danger` makes the confirm button the red one, for things that can't be undone.
export function ConfirmSheet({ title, text, confirmLabel, cancelLabel = "Cancel", danger = false, onConfirm, onClose, pending = false, error = "" }) {
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={title} cancelLabel={cancelLabel} primary={{ label: confirmLabel, danger, busy: pending, props: { onClick: onConfirm } }}>
    {text && <p className="bvb-sheet-text">{text}</p>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
  </Sheet>;
}

// Start a club (a name, nothing else: the description and colour come later in Edit club) or edit one (name, description, colour).
export function ClubFormSheet({ open, onClose, club, onSaved }) {
  const editing = Boolean(club);
  const [name, setName] = useState(club?.name || ""), [about, setAbout] = useState(club?.description || ""), [color, setColor] = useState(clubColor(club));
  const [pending, setPending] = useState(false), [error, setError] = useState(""), { withName, sheet: nameSheet } = useClubName();
  const explain = failure => (codeOf(failure) === "too_many_clubs" ? "You’ve reached the limit for clubs you own." : null);
  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    if (!name.trim()) { setError("Give the club a name."); return; }
    setPending(true); setError("");
    try {
      const data = editing ? { name: name.trim(), description: about.trim() || null, color } : { name: name.trim() };
      if (editing) onSaved(await updateClub(club.id, data));
      else if (!await withName("Start club", async displayName => onSaved(await createClub(displayName ? { ...data, display_name: displayName } : data)), { explain })) setPending(false);
    } catch (failure) {
      setError(codeOf(failure) === "too_many_clubs" ? "You’ve reached the limit for clubs you own." : SAVE_FAILED);
      setPending(false);
    }
  }
  return <Sheet open={open} onClose={() => { if (!pending) onClose(); }} title={editing ? "Edit club" : "Start a club"} primary={{ label: pending ? "Saving…" : editing ? "Save" : "Create club", busy: pending, props: { type: "submit", form: "bv-club-form" } }}>
    <form id="bv-club-form" onSubmit={submit} noValidate aria-busy={pending} className="bvb-sheet-form">
      <TextField label="Club name" id="bv-club-name" value={name} maxLength={80} autoComplete="off" onChange={event => { setName(event.target.value); setError(""); }} />
      {!editing && <p className="bvb-shape-sub">{START_HELP}</p>}
      {editing && <>
        <TextField label="What’s it about? (optional)" id="bv-club-about" multiline rows={3} maxLength={500} value={about} onChange={event => setAbout(event.target.value)} />
        <div className="bvb-swatches"><p className="bvb-field-label">Colour</p><ChipChoiceGroup label="Colour" name="club-color" value={color} onChange={setColor} options={CLUB_COLORS.map(([value, text]) => ({ value, label: <><span className="bvb-swatch" style={{ "--dot": value }} aria-hidden="true" /><span className="bv-sr-only">{text}</span></> }))} /></div></>}
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </form>
    {nameSheet}
  </Sheet>;
}

// Club size (owners): the plan's sizes from the server (size_choices), never fewer than the members already in the club.
export function ClubSizeSheet({ club, onClose, onSaved }) {
  const [size, setSize] = useState(club.member_limit), [pending, setPending] = useState(false), [error, setError] = useState("");
  async function save(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true); setError("");
    try { await updateClub(club.id, { member_limit: size }); onSaved(); } catch { setError(SAVE_FAILED); setPending(false); }
  }
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={CLUB_SIZE} primary={{ label: SAVE, busy: pending, props: { type: "submit", form: "bv-club-size-form", disabled: size === club.member_limit } }}>
    <form id="bv-club-size-form" onSubmit={save} noValidate aria-busy={pending} className="bvb-sheet-form">
      <ChipChoiceGroup label={CLUB_SIZE} name="club-size" value={size == null ? "none" : String(size)} onChange={value => setSize(value === "none" ? null : Number(value))} options={(club.size_choices || []).map(choice => ({ value: choice == null ? "none" : String(choice), label: sizeLabel(choice), disabled: choice != null && choice < club.member_count }))} />
      <p className="bvb-shape-sub">{SIZE_HELP}</p>
      {club.plan === "free" && club.billing?.can_buy && <p className="bvb-shape-sub">{NEED_MORE}</p>}
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </form>
  </Sheet>;
}

// Invite people: one button makes the link and shares it (the phone's share sheet, else it is copied), then says when it stops working and how many
// places are left. An owner or admin can stop the link. `left` is the places left in the club (null when it has no limit).
export function InviteSheet({ open, onClose, clubId, left }) {
  const [invite, setInvite] = useState(null), [qr, setQr] = useState(""), [copied, setCopied] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState(""), [shown, setShown] = useState(false), [ready, setReady] = useState(false);
  async function share() {
    if (pending) return;
    setPending(true); setError("");
    try {
      const made = invite || await createInvite(clubId);
      setInvite(made);
      let done = false;
      if (typeof navigator.share === "function") { try { await navigator.share({ url: made.url }); done = true; } catch (failure) { if (failure?.name === "AbortError") done = true; } }
      if (!done) { try { await navigator.clipboard.writeText(made.url); setCopied(true); setShown(false); } catch { setShown(true); setCopied(false); } }
    } catch { setError("The link couldn’t be made. Please try again."); }
    setPending(false);
  }
  // On open, the club's own active invite is used (the list gives its code; the code lookup gives the token for the link). One is made only when there is none,
  // so opening the sheet again does not pile up invites. If any of that fails, Share invite link still makes one as before.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const active = (await listInvites(clubId)).find(item => item.state === "active");
        if (active) {
          const preview = await getInviteByCode(active.code);
          setInvite(current => current || { id: active.id, code: active.code, expires_at: active.expires_at, max_uses: active.max_uses, url: `${window.location.origin}/c/${preview.token}?ref=club` });
        } else {
          const made = await createInvite(clubId);
          setInvite(current => current || made);
        }
      } catch { /* Share invite link makes one when it is tapped */ }
      setReady(true);
    })();
  }, [clubId]);
  // The QR code of the invite link: its drawing code is loaded only now, when there is a link to draw.
  useEffect(() => {
    if (!invite?.url) return undefined;
    let gone = false;
    import("./qrWriter.js").then(module => module.qrSvg(invite.url)).then(svg => { if (!gone) setQr(svg); }, () => { if (!gone) setQr(""); });
    return () => { gone = true; };
  }, [invite?.url]);
  async function stop() {
    if (!invite || pending) return;
    setPending(true); setError("");
    try { await revokeInvite(clubId, invite.id); setInvite(null); setCopied(false); setShown(false); onClose(); } catch { setError(SAVE_FAILED); }
    setPending(false);
  }
  const places = invite?.max_uses != null ? invite.max_uses : left;
  return <Sheet open={open} onClose={onClose} title="Invite people" focusTitle primary={{ label: SHARE_INVITE_LINK, busy: pending, props: { onClick: share, disabled: !ready } }}>
    {!ready ? <Loading lines={3} /> : <div className="bvb-sheet-form">
      {invite && qr && <div className="bvb-qr" aria-hidden="true" dangerouslySetInnerHTML={{ __html: qr }} />}
      {invite?.code && <div><p className="bvb-shape-sub">{INVITE_CODE}</p><p className="bvb-code">{invite.code}</p></div>}
      <p className="bvb-shape-sub" role="status">{copied ? LINK_COPIED : ""}</p>
      {invite && <p className="bvb-shape-sub">{inviteLine(shortDate(String(invite.expires_at).slice(0, 10)), places)}</p>}
      {shown && invite && <TextField label="Invite link" labelHidden readOnly value={invite.url} aria-label="Invite link" onFocus={event => event.target.select()} />}
      {invite && <div><Button kind="text" onClick={stop} disabled={pending}>{STOP_THIS_LINK}</Button></div>}
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </div>}
  </Sheet>;
}

// Suggest mode (`suggest`): picking a result posts it as a suggestion for the vote and closes the sheet; nothing is added to the club. The results list is
// the one place to add more ways of finding a book (for example the reader's own shelves) for both modes.
// The owner leaves: a successor is required (a radio list of the other members, admins first), and Leave and hand over is the green primary, not red.
export function HandOverLeaveSheet({ title, members, pending, error, onClose, onConfirm }) {
  const [chosen, setChosen] = useState("");
  const others = [...members].filter(member => !member.me).sort((a, b) => (b.role === "admin") - (a.role === "admin"));
  return <Sheet open width="list" onClose={() => { if (!pending) onClose(); }} title={title} primary={{ label: LEAVE_AND_HAND_OVER, busy: pending, props: { disabled: !chosen, onClick: () => onConfirm(others.find(member => String(member.user_id) === chosen)?.user_id) } }}>
    <p className="bvb-sheet-text">{CHOOSE_WHO_RUNS}</p>
    <ListRows aria-label={CHOOSE_WHO_RUNS}>{others.map(member => <ListRow key={member.user_id} lead={<Avatar name={member.name} colour={colourFor(member.name)} size="m" />} title={member.name} detail={member.role === "admin" ? ROLE_ADMIN : undefined}
      selected={chosen === String(member.user_id)} onClick={() => setChosen(String(member.user_id))} />)}</ListRows>
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
  </Sheet>;
}

// Add a book: find it, then, only when the club isn't reading anything yet, one question: read it now or read it next (with a Back to the results). When the club
// already has a book, the only place a new one can go is Up next, so there is no question. After "Read it now" the parent opens the reading plan, filled in for you.
// `past`: a book the club has already read (a club moving to Bookvane). One tap adds it to Read together, with no date.
export function AddBookSheet({ open, onClose, clubId, hasCurrent, onAdded, suggest = false, past = false }) {
  const [query, setQuery] = useState(""), [results, setResults] = useState([]), [settled, setSettled] = useState(""), [picked, setPicked] = useState(null), [when, setWhen] = useState("now");
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const latest = useRef(0);
  useEffect(() => {
    const text = query.trim();
    const id = ++latest.current;
    if (text.length < 2) return undefined;
    const timer = setTimeout(() => {
      getBookSuggestions(text).then(items => { if (id === latest.current) { setResults(Array.isArray(items) ? items.filter(item => Number.isSafeInteger(item?.id) && item.title) : []); setSettled(text); } }, () => { if (id === latest.current) { setResults([]); setSettled(text); } });
    }, 200);
    return () => clearTimeout(timer);
  }, [query]);
  const failure = failed => setError(codeOf(failed) === "too_many_books" ? "This club has as many books as it can hold." : SAVE_FAILED);
  async function add(book, now) {
    if (pending) return;
    setPending(true); setError("");
    try {
      const added = await addClubBook(clubId, { book_id: book.id, status: now ? "current" : "upcoming", ...(now ? { starts_on: localToday() } : {}) });
      onAdded({ id: added.id, now });
    } catch (failed) { failure(failed); setPending(false); }
  }
  // From your shelves: before anything is typed, up to five Want to read and up to five Owned books of the reader's own.
  const [shelves, setShelves] = useState([]);
  useEffect(() => {
    let gone = false;
    Promise.all([getLibraryPage({ facet: "want", sort: "added", limit: "5" }), getLibraryPage({ facet: "all", owned: "true", sort: "added", limit: "5" })]).then(([want, owned]) => {
      if (gone) return;
      const seen = new Set(), rows = [];
      for (const [shelf, page] of [[WANT_TO_READ, want], [OWNED, owned]]) for (const item of (page?.items || []).slice(0, 5)) if (item.book?.id && !seen.has(item.book.id)) { seen.add(item.book.id); rows.push({ shelf, book: item.book }); }
      setShelves(rows);
    }, () => {});
    return () => { gone = true; };
  }, []);
  async function pick(book) {
    if (pending) return;
    if (past) {
      setPending(true); setError("");
      try { await addClubBook(clubId, { book_id: book.id, status: "past" }); onAdded({ past: true }); } catch (failed) { failure(failed); setPending(false); }
      return;
    }
    if (suggest) {
      setPending(true); setError("");
      try { await suggestBook(clubId, book.id); onAdded({ suggested: true }); } catch { setError(SAVE_FAILED); setPending(false); }
      return;
    }
    if (hasCurrent) { add(book, false); return; }
    setPicked(book); setWhen("now");
  }
  const text = query.trim(), shown = text.length >= 2 ? results : [], none = text.length >= 2 && settled === text && results.length === 0;
  const authorOf = book => (typeof book.authors?.[0] === "string" ? book.authors[0] : book.authors?.[0]?.name);
  const result = (book, extra) => <ListRow key={book.id} lead={<Cover book={{ title: book.title, cover_image_url: book.cover_image_url ?? book.cover_url ?? null, authors: [] }} size="xs" />} title={book.title}
    detail={[authorOf(book), extra].filter(Boolean).join(" · ")} onClick={() => pick(book)} {...(extra ? { value: ADD } : {})} />;
  return <Sheet open={open} onClose={() => { if (!pending) onClose(); }} title={picked ? picked.title : past ? ADD_PAST_BOOKS : suggest ? SUGGEST_A_BOOK : ADD_A_BOOK} width="list" primary={picked ? { label: ADD_TO_CLUB, busy: pending, props: { onClick: () => add(picked, when === "now") } } : undefined}>
    {!picked ? <div className="bvb-sheet-form">
      <TextField label="Search books" id="bv-club-find" type="search" placeholder="Search by title or author" value={query} maxLength={200} autoComplete="off" onChange={event => setQuery(event.target.value)} />
      {text.length < 2 && shelves.length > 0 && <section aria-labelledby="bv-club-shelves-h"><h3 id="bv-club-shelves-h" className="bvb-shape-h3">{FROM_YOUR_SHELVES}</h3>
        <ListRows>{shelves.map(({ shelf, book }) => result(book, shelf))}</ListRows></section>}
      {shown.length > 0 && <ListRows aria-label="Books">{shown.map(book => result(book))}</ListRows>}
      {none && <Empty title="No books found." />}
    </div> : <div className="bvb-sheet-form">
      <div><Button kind="text" onClick={() => setPicked(null)}><ChevronLeft aria-hidden="true" />{BACK}</Button></div>
      <ChipChoiceGroup label={picked.title} name="club-when" value={when} onChange={setWhen} options={[{ value: "now", label: READ_IT_NOW }, { value: "next", label: READ_IT_NEXT }]} /></div>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
  </Sheet>;
}
