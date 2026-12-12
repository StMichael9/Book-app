import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getBooks } from "../../api/books.js";
import { getPreferences, savePreferences } from "../../api/preferences.js";
import { saveTaste } from "../../api/taste.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import { catalogueResponse, useRequest } from "../ui-v2/data.js";
import GenrePicker from "../ui-v2/GenrePicker.jsx";
import { useGenres } from "../ui-v2/useGenres.js";
import { useReader } from "../ui-v2/readerState.js";
import { TextField } from "../blocks/index.js";
import { useProfile } from "../profile/profileState.js";
import { NAME_LABEL, nameFailure, nameProblem } from "../clubs/ClubNameSheet.jsx";
import { BookCover, BookSkeletons, Button, EmptyState } from "../ui-v2/primitives.jsx";
import "../../styles/ui-v2/welcome.css";

const SIZE = 24;
const SAVE_FAILED = "Your choices couldn’t be saved. Please try again.";

// Step 2 shows books from ANY chosen genre: one request per genre (at most 8), merged one from each genre in turn, without repeats.
// The books API combines several tags with AND, which empties the grid as soon as a few genres are picked.
const MAX_GENRES = 8;
function mergeRoundRobin(lists) {
  const seen = new Set(), out = [];
  for (let index = 0; out.length < SIZE && lists.some(list => index < list.length); index += 1) {
    for (const list of lists) {
      const book = list[index];
      if (book && !seen.has(book.id) && out.length < SIZE) { seen.add(book.id); out.push(book); }
    }
  }
  return out;
}
async function loadTasteBooks(genreKeys, scope) {
  const keys = genreKeys.slice(0, MAX_GENRES), size = Math.max(4, Math.ceil(SIZE / Math.max(keys.length, 1)));
  const ask = params => getBooks({ sort: "mix", cacheScope: scope, ...params }).then(catalogueResponse);
  if (keys.length) {
    const settled = await Promise.allSettled(keys.map(key => ask({ tag: [key], size })));
    const merged = mergeRoundRobin(settled.filter(result => result.status === "fulfilled").map(result => result.value.items));
    if (merged.length) return merged;
    if (settled.every(result => result.status === "rejected")) throw settled[0].reason;
  }
  // No genres, or nothing in them: the plain mix, so the grid is never blank.
  return (await ask({ size: SIZE })).items;
}

// A tap toggles a tick; nothing is sent until "Show my books".
function TasteStep({ request, tapped, setTapped }) {
  const toggle = id => setTapped(list => list.includes(id) ? list.filter(item => item !== id) : [...list, id]);
  if (request.loading) return <BookSkeletons count={9} />;
  if (request.error) return <EmptyState error title="The books couldn’t load." action={<Button onClick={request.retry}>Try again</Button>}>Nothing has been saved.</EmptyState>;
  return <ul className="bv-welcome-grid">{request.data.map(book => {
    const on = tapped.includes(book.id);
    return <li key={book.id}><button type="button" className={`bv-welcome-tile${on ? " is-on" : ""}`} aria-pressed={on} aria-label={on ? `${book.title}, enjoyed` : book.title} onClick={() => toggle(book.id)}>
      <BookCover book={book} decorative size="small" />{on && <span className="bv-welcome-tick" aria-hidden="true">✓</span>}
    </button></li>;
  })}</ul>;
}

// /welcome: three quiet steps after sign-up (a name, genres, a few books). Skip is always at the top right and sends nothing more.
export default function WelcomePage() {
  const navigate = useNavigate(), reader = useReader(), genres = useGenres();
  const profile = useProfile(), [step, setStep] = useState(1), [typed, setTyped] = useState(null), [nameError, setNameError] = useState(""), [naming, setNaming] = useState(false), [chosen, setPicked] = useState(null), [tapped, setTapped] = useState([]);
  const current = useRequest(getPreferences, "welcome:preferences");
  const next = useReadingCommand(SAVE_FAILED), finish = useReadingCommand(SAVE_FAILED);
  const heading = useRef(null);
  // Genres already saved start ticked; the reader's own choices take over from the first tap.
  const known = useMemo(() => genres.genres && Array.isArray(current.data) ? current.data.map(item => item?.tag?.name).filter(name => genres.byKey[name]) : [], [current.data, genres.genres, genres.byKey]);
  const picked = chosen ?? known;
  const auth = useAuth();
  const tasteKeys = [...picked.slice(0, MAX_GENRES)].sort();
  const books = useRequest(() => loadTasteBooks(tasteKeys, `session:${auth.sessionGeneration}`), `welcome:${auth.sessionGeneration}:${tasteKeys.join(",")}`, step === 3);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);

  // The name starts as the reader's own name or @handle, never anything from the email.
  const name = typed ?? profile?.profile?.display_name ?? profile?.profile?.handle ?? "";
  async function goName() {
    const trimmed = name.trim().replace(/\s+/g, " ");
    if (!trimmed || trimmed === profile?.profile?.display_name) { setStep(2); return; }
    const problem = nameProblem(trimmed);
    if (problem) { setNameError(problem); return; }
    setNameError("");
    setNaming(true);
    try { await profile.save({ display_name: trimmed }); setStep(2); }
    catch (failure) { setNameError(nameFailure(failure) || SAVE_FAILED); }
    finally { setNaming(false); }
  }
  const skip = () => navigate("/home");
  function goNext() {
    next.run(async assertCurrent => {
      if (picked.length) {
        const ids = picked.map(key => genres.idFor(key));
        if (ids.some(id => id == null)) throw new Error(SAVE_FAILED);
        // Choices that aren't genres (an older mood or theme) stay as they were, exactly as on the Preferences page.
        const saved = Array.isArray(current.data) ? current.data : [];
        const kept = saved.filter(item => !genres.byKey[item.tag?.name]).map(item => item.tag_id);
        await savePreferences({ tagIds: [...kept, ...ids], sourceText: saved[0]?.source_text || "" });
        reader.preferencesSaved();
        assertCurrent();
      }
    }, () => setStep(3));
  }
  function show() {
    finish.run(async assertCurrent => {
      // Only taps on books still in the grid are sent.
      const shown = new Set((books.data || []).map(book => book.id)), ids = tapped.filter(id => shown.has(id));
      if (ids.length) { await saveTaste(ids); assertCurrent(); }
    }, () => navigate("/home"));
  }

  const waiting = current.loading || genres.loading;
  const error = step === 1 ? "" : step === 2 ? next.error : finish.error;
  return <section className="bv-container bv-welcome">
    <div className="bv-welcome-top"><span className="bv-welcome-step">{`Step ${step} of 3`}</span><Button variant="quiet" onClick={skip}>Skip for now</Button></div>
    <div className="bv-welcome-body">
      {step === 1 ? <div className="bvb-root">
        <h1 ref={heading} tabIndex={-1}>What should we call you?</h1>
        <p className="bv-welcome-help">Only people in your clubs see it, and your profile if you make it public.</p>
        <TextField label={NAME_LABEL} id="bv-welcome-name" value={name} maxLength={60} autoComplete="nickname" helper="You can change it any time in Settings." error={nameError || undefined}
          disabled={naming} onChange={event => { setTyped(event.target.value); setNameError(""); }} />
      </div> : step === 2 ? <>
        <h1 ref={heading} tabIndex={-1}>What do you like to read?</h1>
        <p className="bv-welcome-help">Pick as many as you like. You can change these any time.</p>
        {waiting ? <p className="bv-loading-message" role="status">Loading…</p> : genres.failed || !genres.genres?.length ? <EmptyState error title="Genres aren’t available right now." action={<Button onClick={genres.retry}>Try again</Button>}>Nothing has been saved.</EmptyState>
          : <GenrePicker multiple compact value={picked} onChange={setPicked} disabled={next.pending} label="Genres" />}
      </> : <>
        <h1 ref={heading} tabIndex={-1}>Tap a few books you’ve enjoyed</h1>
        <p className="bv-welcome-help">Only you see this. It helps us pick books for you.</p>
        <TasteStep request={books} tapped={tapped} setTapped={setTapped} />
      </>}
      {error && <p className="bv-field-error" role="alert">{error}</p>}
    </div>
    <div className="bv-welcome-foot">
      {step === 1 ? <>
        <span />
        <Button className="bv-welcome-main" onClick={goName} disabled={naming}>{naming ? "Saving…" : "Next"}</Button>
      </> : step === 2 ? <>
        <span className="bv-welcome-count">{picked.length} picked</span>
        <Button className="bv-welcome-main" onClick={goNext} disabled={waiting || next.pending || !genres.idsReady}>{next.pending ? "Saving…" : "Next"}</Button>
      </> : <>
        <Button variant="quiet" onClick={() => setStep(2)} disabled={finish.pending}>Back</Button>
        <Button className="bv-welcome-main" onClick={show} disabled={finish.pending}>{finish.pending ? "Saving…" : "Show my books"}</Button>
      </>}
    </div>
  </section>;
}
