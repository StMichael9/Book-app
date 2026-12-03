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
import { BookCover, BookSkeletons, Button, EmptyState } from "../ui-v2/primitives.jsx";
import "../../styles/ui-v2/welcome.css";

const SIZE = 24;
const SAVE_FAILED = "Your choices couldn’t be saved. Please try again.";

// Step 2: popular books from the chosen genres, as a cover grid. A tap toggles a tick; nothing is sent until "Show my books".
function TasteStep({ genreKeys, tapped, setTapped }) {
  const auth = useAuth();
  const key = genreKeys.join(",");
  const request = useRequest(async () => catalogueResponse(await getBooks({ sort: "mix", size: SIZE, ...(genreKeys.length ? { tag: genreKeys } : {}), cacheScope: `session:${auth.sessionGeneration}` })), `welcome:${auth.sessionGeneration}:${key}`);
  const toggle = id => setTapped(list => list.includes(id) ? list.filter(item => item !== id) : [...list, id]);
  if (request.loading) return <BookSkeletons count={9} />;
  if (request.error) return <EmptyState error title="The books couldn’t load." action={<Button onClick={request.retry}>Try again</Button>}>Nothing has been saved.</EmptyState>;
  return <ul className="bv-welcome-grid">{request.data.items.map(book => {
    const on = tapped.includes(book.id);
    return <li key={book.id}><button type="button" className={`bv-welcome-tile${on ? " is-on" : ""}`} aria-pressed={on} aria-label={on ? `${book.title}, enjoyed` : book.title} onClick={() => toggle(book.id)}>
      <BookCover book={book} decorative size="small" />{on && <span className="bv-welcome-tick" aria-hidden="true">✓</span>}
    </button></li>;
  })}</ul>;
}

// /welcome: two quiet steps after sign-up. Skip is always at the top right and sends nothing more.
export default function WelcomePage() {
  const navigate = useNavigate(), reader = useReader(), genres = useGenres();
  const [step, setStep] = useState(1), [chosen, setPicked] = useState(null), [tapped, setTapped] = useState([]);
  const current = useRequest(getPreferences, "welcome:preferences");
  const next = useReadingCommand(SAVE_FAILED), finish = useReadingCommand(SAVE_FAILED);
  const heading = useRef(null);
  // Genres already saved start ticked; the reader's own choices take over from the first tap.
  const known = useMemo(() => genres.genres && Array.isArray(current.data) ? current.data.map(item => item?.tag?.name).filter(name => genres.byKey[name]) : [], [current.data, genres.genres, genres.byKey]);
  const picked = chosen ?? known;
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);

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
    }, () => setStep(2));
  }
  function show() {
    finish.run(async assertCurrent => {
      if (tapped.length) { await saveTaste(tapped); assertCurrent(); }
    }, () => navigate("/home"));
  }

  const waiting = current.loading || genres.loading;
  const error = step === 1 ? next.error : finish.error;
  return <section className="bv-container bv-welcome">
    <div className="bv-welcome-top"><span className="bv-welcome-step">{step === 1 ? "Step 1 of 2" : "Step 2 of 2"}</span><Button variant="quiet" onClick={skip}>Skip for now</Button></div>
    <div className="bv-welcome-body">
      {step === 1 ? <>
        <h1 ref={heading} tabIndex={-1}>What do you like to read?</h1>
        <p className="bv-welcome-help">Pick as many as you like. You can change these any time.</p>
        {waiting ? <p className="bv-loading-message" role="status">Loading…</p> : genres.failed || !genres.genres?.length ? <EmptyState error title="Genres aren’t available right now." action={<Button onClick={genres.retry}>Try again</Button>}>Nothing has been saved.</EmptyState>
          : <GenrePicker multiple compact value={picked} onChange={setPicked} disabled={next.pending} label="Genres" />}
      </> : <>
        <h1 ref={heading} tabIndex={-1}>Tap a few books you’ve enjoyed</h1>
        <p className="bv-welcome-help">Only you see this. It helps us pick books for you.</p>
        <TasteStep genreKeys={picked} tapped={tapped} setTapped={setTapped} />
      </>}
      {error && <p className="bv-field-error" role="alert">{error}</p>}
    </div>
    <div className="bv-welcome-foot">
      {step === 1 ? <>
        <span className="bv-welcome-count">{picked.length} picked</span>
        <Button className="bv-welcome-main" onClick={goNext} disabled={waiting || next.pending || !genres.idsReady}>{next.pending ? "Saving…" : "Next"}</Button>
      </> : <>
        <Button variant="quiet" onClick={() => setStep(1)} disabled={finish.pending}>Back</Button>
        <Button className="bv-welcome-main" onClick={show} disabled={finish.pending}>{finish.pending ? "Saving…" : "Show my books"}</Button>
      </>}
    </div>
  </section>;
}
