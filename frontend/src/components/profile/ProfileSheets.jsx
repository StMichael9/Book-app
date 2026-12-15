import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Ban, BookOpen, Calendar, Check, CircleUser, Link, Lock } from "lucide-react";
import { addBookcaseBooks, checkHandle, getBookcaseCandidates, getHandleSuggestion } from "../../api/profile.js";
import { Button as BlockButton, Cover, ListRow, ListRows, PersonAvatar, RowIcon, Sheet, TextField } from "../blocks/index.js";
import { AVATAR_COLOURS, AVATAR_ICONS, DEFAULT_AVATAR_COLOUR, avatarInk } from "./avatarData.js";
import { HANDLE, HANDLE_ERROR, isHandleError, saveMessage } from "./profileForm.js";
import { useProfile } from "./profileState.js";

export function HandleField({ value, onChange, error, id, status, labelHidden = false, children }) {
  return <div className="bv-handle-field"><TextField id={id} label="Your link" labelHidden={labelHidden} prefix="bookvane.me/u/" helper="3–30 lowercase letters, numbers or hyphens." error={error || undefined}
    value={value} maxLength={30} autoCapitalize="none" autoCorrect="off" spellCheck="false" autoComplete="off" onChange={event => onChange(event.target.value.toLowerCase())} />
    {!error && status === "available" && <p className="bv-handle-status" role="status"><Check aria-hidden="true" size={18} strokeWidth={2} />Available</p>}
    {!error && status === "taken" && <p className="bv-handle-status bv-handle-status--taken" role="status">Taken. Try another.</p>}
    {children}</div>;
}

// Checks a typed handle 400 ms after the last key. The answer is kept with the handle it was for, so a late answer for an
// older value is ignored. Nothing is asked for an invalid handle or for the one already saved.
function useHandleCheck(handle, enabled, saved) {
  const [result, setResult] = useState({ handle: "", status: null });
  useEffect(() => {
    if (!enabled || handle === saved || !HANDLE.test(handle)) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      checkHandle(handle).then(answer => { if (live) setResult({ handle, status: answer?.available ? "available" : answer?.reason === "handle_taken" ? "taken" : "unavailable" }); }, () => {});
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [handle, enabled, saved]);
  return result.handle === handle && enabled ? result.status : null;
}

// What a public profile shows and never shows; the same two lines on the one-time sheet and the Make public confirm.
export function SheetFacts() {
  return <ul className="bv-sheet-facts"><li><Check aria-hidden="true" />Shown: your name, bio, yearly stats, and shared lists</li><li><Lock aria-hidden="true" />Always private: notes, ratings, reading history, and private lists</li></ul>;
}

// ---- Edit profile ----------------------------------------------------------------------------------------------

function Picker({ legend, children }) {
  return <fieldset className="bv-picker"><legend>{legend}</legend>{children}</fieldset>;
}

function EditForm({ profile, onDone }) {
  const { save } = useProfile();
  const [reading, setReading] = useState({ busy: false, error: "" });
  // A Switch is immediate: it saves by itself, apart from Save, with its own error line.
  async function setShowReading(next) {
    setReading({ busy: true, error: "" });
    try { await save({ show_reading_now: next }); setReading({ busy: false, error: "" }); } catch { setReading({ busy: false, error: "We couldn’t save that. Please try again." }); }
  }
  const [form, setForm] = useState({ display_name: profile.display_name || "", bio: profile.bio || "",
    avatar_icon: profile.avatar_icon || null, avatar_color: profile.avatar_color || DEFAULT_AVATAR_COLOUR });
  const [error, setError] = useState(""), [pending, setPending] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const changes = {};
    for (const field of ["display_name", "bio"]) if (form[field].trim() !== (profile[field] || "")) changes[field] = form[field].trim();
    if (form.avatar_icon !== (profile.avatar_icon || null)) changes.avatar_icon = form.avatar_icon;
    if (form.avatar_color !== (profile.avatar_color || DEFAULT_AVATAR_COLOUR)) changes.avatar_color = form.avatar_color;
    if (!Object.keys(changes).length) { onDone(); return; }
    setPending(true); setError("");
    try { await save(changes); onDone(); } catch (requestError) { setError(saveMessage(requestError)); setPending(false); }
  }
  return <form className="bv-profile-edit" onSubmit={submit} aria-busy={pending}>
    <ListRows><ListRow title="Show what I'm reading" error={reading.error} toggle={{ checked: profile.show_reading_now !== false, busy: reading.busy, onChange: setShowReading }} /></ListRows>
    <div className="bv-picker-preview"><PersonAvatar size="xl" person={profile} preview={{ icon: form.avatar_icon, colour: form.avatar_color }} /></div>
    <Picker legend="Icon"><div className="bv-icon-grid">{AVATAR_ICONS.map(([key, label, Icon]) => <label key={key} className="bv-pick">
      <input type="radio" name="avatar_icon" value={key} checked={form.avatar_icon === key} onChange={() => setForm({ ...form, avatar_icon: key })} />
      <span><Icon aria-hidden="true" /></span><b className="bv-sr-only">{label}</b></label>)}</div></Picker>
    <Picker legend="Colour"><div className="bv-colour-grid">{AVATAR_COLOURS.map(([key, label, hex]) => <label key={key} className="bv-pick bv-pick--colour">
      <input type="radio" name="avatar_color" value={key} checked={form.avatar_color === key} onChange={() => setForm({ ...form, avatar_color: key })} />
      <span style={{ background: hex, "--bv-pick-ink": avatarInk(hex) }}><Check aria-hidden="true" /></span><em>{label}</em></label>)}</div></Picker>
    <div className="bv-field"><label htmlFor="bv-profile-name">Display name</label><input id="bv-profile-name" value={form.display_name} maxLength={40} placeholder="Add your name" autoComplete="name" onChange={event => setForm({ ...form, display_name: event.target.value })} /></div>
    <div className="bv-field"><label htmlFor="bv-profile-bio">Bio</label><textarea id="bv-profile-bio" rows={3} value={form.bio} maxLength={160} aria-describedby="bv-profile-bio-count" onChange={event => setForm({ ...form, bio: event.target.value })} /><small id="bv-profile-bio-count">{form.bio.length}/160</small></div>
    {error && <p className="bv-field-error" role="alert">{error}</p>}
    <div className="bvb-sheet-actions"><BlockButton kind="primary" type="submit" busy={pending}>{pending ? "Saving…" : "Save"}</BlockButton><BlockButton kind="text" disabled={pending} onClick={onDone}>Cancel</BlockButton></div>
  </form>;
}

// A bottom sheet on phones and a dialog on desktop. The form mounts only while open, so it always starts from the saved profile.
export function EditProfileSheet({ profile, open, onClose }) {
  return <Sheet open={open} onClose={onClose} title="Edit profile" bare>{open && <EditForm profile={profile} onDone={onClose} />}</Sheet>;
}

// ---- Your link (opened from the profile Menu) ------------------------------------------------------------------------------------
function LinkForm({ profile, onDone }) {
  const { save } = useProfile();
  const saved = profile.handle || "";
  const [handle, setHandle] = useState(saved), [error, setError] = useState(""), [pending, setPending] = useState(false);
  const status = useHandleCheck(handle, true, saved);
  const ready = handle !== saved && HANDLE.test(handle) && status !== "taken";
  async function submit() {
    setPending(true); setError("");
    try { await save({ handle }); onDone(); } catch (requestError) { setError(saveMessage(requestError)); setPending(false); }
  }
  const handleError = isHandleError(error) ? error : "";
  return <Sheet open onClose={() => !pending && onDone()} title="Your link" primary={{ label: "Save", busy: pending, props: { disabled: !ready, onClick: submit } }}>
    <HandleField id="bv-link-handle" labelHidden value={handle} error={handleError} status={status} onChange={value => { setHandle(value); setError(""); }}>
      <p className="bv-help">Links you’ve already shared will stop working.</p></HandleField>
    {error && !handleError && <p className="bv-field-error" role="alert">{error}</p>}
  </Sheet>;
}

export function LinkSheet({ profile, open, onClose }) {
  return open ? <LinkForm profile={profile} onDone={onClose} /> : null;
}

// ---- Share your profile? (the only way to make a profile public from the page) -------------------------------------------------

const FACTS = [[CircleUser, "Your name, bio and lists you've shared"], [BookOpen, "The books you've added, and what you're reading now"], [Calendar, "How many books you've read this year"], [Ban, "Never your notes, ratings, dates, private lists or the rest of My Books"]];

function ShareForm({ profile, onDone, onPublic }) {
  const { save } = useProfile();
  const saved = profile.handle || "";
  const [handle, setHandle] = useState(saved), [error, setError] = useState(""), [pending, setPending] = useState(false);
  const [changing, setChanging] = useState(false), [suggesting, setSuggesting] = useState(!saved);
  // Someone with no handle gets a suggestion from their name, so it works in one tap. If it can't be fetched, they type one.
  useEffect(() => {
    if (saved) return undefined;
    let live = true;
    getHandleSuggestion().then(answer => { if (live && answer?.handle) setHandle(current => current || answer.handle); else if (live) setChanging(true); }, () => { if (live) setChanging(true); })
      .finally(() => { if (live) setSuggesting(false); });
    return () => { live = false; };
  }, [saved]);
  const status = useHandleCheck(handle, changing, saved);
  async function submit() {
    if (handle !== saved && !HANDLE.test(handle)) { setChanging(true); setError(HANDLE_ERROR); return; }
    setPending(true); setError("");
    try { await save({ ...(handle !== saved ? { handle } : {}), profile_public: true }); onPublic(); onDone(); } catch (requestError) {
      if (String(requestError?.detail?.code || "").startsWith("handle_")) setChanging(true);
      setError(saveMessage(requestError));
      setPending(false);
    }
  }
  const handleError = isHandleError(error) ? error : "";
  return <Sheet open onClose={() => !pending && onDone()} title="Share your profile?" primary={{ label: "Make public and share", busy: pending, props: { disabled: suggesting, onClick: submit } }}>
    <p>Anyone with your link will see:</p>
    <ListRows>{FACTS.map(([Icon, text]) => <ListRow key={text} full lead={<RowIcon icon={Icon} />} title={text} />)}</ListRows>
    {!changing && handle && <ListRows><ListRow full lead={<RowIcon icon={Link} />} title={"bookvane.me/u/" + handle} /></ListRows>}
    {changing && <HandleField id="bv-public-handle" value={handle} error={handleError} status={status} onChange={value => { setHandle(value); setError(""); }} />}
    {error && !handleError && <p className="bv-field-error" role="alert">{error}</p>}
  </Sheet>;
}

export function ShareProfileSheet({ profile, open, onClose, onPublic }) {
  return open ? <ShareForm profile={profile} onDone={onClose} onPublic={onPublic} /> : null;
}

// ---- Add books -----------------------------------------------------------------------------------------------------------------------

export function AddBooksSheet({ open, onClose, onAdded }) {
  return open ? <AddBooksForm onClose={onClose} onAdded={onAdded} /> : null;
}

function AddBooksForm({ onClose, onAdded }) {
  const [books, setBooks] = useState([]), [total, setTotal] = useState(null), [picked, setPicked] = useState([]), [error, setError] = useState(""), [pending, setPending] = useState(false), [failed, setFailed] = useState(false);
  const busy = useRef(false), end = useRef(null), seen = useRef(0);
  useEffect(() => { seen.current = books.length; });
  async function more() {
    if (busy.current) return;
    busy.current = true;
    try {
      const page = await getBookcaseCandidates(seen.current);
      const fresh = page.books || [];
      setBooks(previous => { const seen = new Set(previous.map(book => book.id)); return [...previous, ...fresh.filter(book => !seen.has(book.id))]; });
      setTotal(fresh.length ? page.total ?? null : 0); setFailed(false);
    } catch { setFailed(true); }
    busy.current = false;
  }
  const hasMore = total === null || books.length < total;
  const loadMore = useEffectEvent(more);
  useEffect(() => {
    if (!hasMore || failed || !end.current || typeof IntersectionObserver === "undefined") { if (total === null && !failed) loadMore(); return undefined; }
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) loadMore(); }, { rootMargin: "300px" });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasMore, failed, books.length, total]);
  const toggle = id => setPicked(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]));
  async function add() {
    setPending(true); setError("");
    try { await addBookcaseBooks(picked); onAdded?.(); onClose(); } catch { setError("We couldn’t save that. Please try again."); setPending(false); }
  }
  const label = picked.length === 1 ? "Add 1 book" : `Add ${picked.length} books`;
  return <Sheet open onClose={() => !pending && onClose()} title="Add books" width="list" primary={{ label, busy: pending, props: { disabled: picked.length === 0, onClick: add } }}>
    <p>Choose the books you’d like people to see.</p>
    <ul className="bvp-picks">{books.map(book => <li key={book.id}><button type="button" className="bvp-pick" aria-pressed={picked.includes(book.id)} aria-label={book.title} onClick={() => toggle(book.id)}>
      <Cover book={book} size="m" /><span className="bvp-check" aria-hidden="true">{picked.includes(book.id) && <Check />}</span></button></li>)}</ul>
    {hasMore && !failed && <div ref={end} className="bvb-case-end" aria-hidden="true" />}
    {failed && <p role="alert" className="bv-field-error">We couldn’t load this just now. <BlockButton kind="text" size="compact" onClick={more}>Try again</BlockButton></p>}
    {error && <p role="alert" className="bv-field-error">{error}</p>}
  </Sheet>;
}
