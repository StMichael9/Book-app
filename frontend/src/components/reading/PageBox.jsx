import { useEffect, useRef, useState } from "react";
import { updateReadingAttempt } from "../../api/reading.js";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import { Button, TextField } from "../blocks/index.js";
import { localToday } from "./localToday.js";
import { SEND_PROGRESS_DAY, UNREADABLE, isLast, pageOf, parseProgress } from "./progressInput.js";

// The page box on the page: "Page or %" and the one primary, "Save page". It saves where you are and nothing else (thoughts live in
// Notes). "Saved page 52" is a quiet status that fades. Saving the last page asks "Finished the book?" right under the box.
const CONFIRM_MS = 4000, FADE_MS = 300;

export default function PageBox({ entry, attempt, minVersion = 0, readOnly = false, onSaved, onFinished }) {
  const [value, setValue] = useState(""), [total, setTotal] = useState("");
  const [asking, setAsking] = useState(false), [error, setError] = useState(""), [totalError, setTotalError] = useState(""), [status, setStatus] = useState(""), [fading, setFading] = useState(false), [prompt, setPrompt] = useState(false);
  const field = useRef(null), totalField = useRef(null);
  const command = useReadingCommand("Your progress couldn’t be saved. Please try again.");
  const finish = useReadingCommand("Your progress couldn’t be saved. Please try again.");
  // A save returns the newest version of the book's entry; the next save (or Yes, finished) must send that one.
  const [savedVersion, setSavedVersion] = useState(0), [savedAt, setSavedAt] = useState(0);
  const version = Math.max(entry.version, savedVersion, minVersion);
  const known = attempt.total_pages || null;
  const typed = parseProgress(value);
  const hint = typed?.unit === "percent" && known ? `about page ${pageOf(typed, known)}` : undefined;

  function submit(event) {
    event.preventDefault();
    const progress = parseProgress(value.trim());
    if (!progress) { setError(UNREADABLE); field.current?.focus(); return; }
    let pages = known;
    if (progress.unit === "pages") {
      if (!pages) {
        // The page total is asked for once, right here.
        const asked = Number(total);
        if (!asking || !Number.isInteger(asked) || asked < 1) { setAsking(true); queueMicrotask(() => totalField.current?.focus()); return; }
        pages = asked;
      }
      if (progress.value > pages) { setError(`Your copy has ${pages} pages.`); field.current?.focus(); return; }
    }
    setError(""); setStatus(""); setPrompt(false);
    command.run(() => updateReadingAttempt(attempt.id, {
      expected_version: version,
      progress_unit: progress.unit, progress_value: progress.value, ...(pages && !known ? { total_pages: pages } : {}),
      ...(SEND_PROGRESS_DAY ? { on: localToday() } : {}),
    }), result => {
      setSavedVersion(result.entry?.version ?? 0);
      setValue(""); setTotal(""); setAsking(false); setTotalError("");
      setStatus(progress.unit === "pages" ? `Saved page ${progress.value}` : `Saved ${progress.value}%`); setSavedAt(Date.now());
      setPrompt(isLast(progress, pages));
      onSaved?.(result, { finishing: isLast(progress, pages) });
    });
  }
  // The confirmation fades after a few seconds (the fade itself is CSS, and off for reduced motion).
  useEffect(() => {
    if (!savedAt) return undefined;
    setFading(false);
    const fade = setTimeout(() => setFading(true), CONFIRM_MS - FADE_MS), timer = setTimeout(() => { setStatus(""); setFading(false); }, CONFIRM_MS);
    return () => { clearTimeout(fade); clearTimeout(timer); };
  }, [savedAt]);
  function yes() {
    const today = localToday();
    const ended_on = attempt.started_on && attempt.started_on > today ? attempt.started_on : today;
    finish.run(() => updateReadingAttempt(attempt.id, { expected_version: version, state: "finished", ended_on }), result => { setPrompt(false); onFinished?.(result); });
  }
  return <form className="bvr-progress-form" onSubmit={submit} noValidate aria-busy={command.pending}>
    <div className="bvr-save">
      <TextField ref={field} label="Page or %" inputMode="decimal" autoComplete="off" value={value} disabled={readOnly} error={error} helper={hint}
        onChange={event => { setValue(event.target.value); setError(""); }} />
      <Button kind="primary" type="submit" disabled={readOnly} busy={command.pending}>{command.pending ? "Saving…" : "Save page"}</Button>
      {asking && <div className="bvr-save-wide"><TextField ref={totalField} label="How many pages in your copy?" inputMode="numeric" autoComplete="off" value={total} error={totalError}
        onChange={event => { setTotal(event.target.value); setTotalError(""); }} /></div>}
    </div>
    <p role="status" className={`bvr-save-status${fading ? " is-fading" : ""}`} key={savedAt}>{status && <><span aria-hidden="true">✓ </span>{status}</>}</p>
    {(command.error || finish.error) && <p role="alert" className="bvr-error">{command.error || finish.error}</p>}
    {prompt && <div className="bvr-confirm" role="group" aria-label="Finished the book?"><p>Finished the book?</p>
      <div><Button kind="secondary" size="compact" busy={finish.pending} onClick={yes}>Yes, finished</Button><Button kind="text" size="compact" onClick={() => setPrompt(false)}>Not yet</Button></div></div>}
  </form>;
}
