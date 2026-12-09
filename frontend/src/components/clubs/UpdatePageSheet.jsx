import { useState } from "react";
import { ensureLibraryBook, getReadingWorkspace, lookupLibraryBooks, updateReadingAttempt } from "../../api/reading.js";
import { startReading } from "../reading/home/homeLogic.js";
import { localToday } from "../reading/localToday.js";
import { SEND_PROGRESS_DAY, UNREADABLE, isLast, parseProgress } from "../reading/progressInput.js";
import { Sheet, TextField } from "../blocks/index.js";
import { FINISHED_THE_BOOK, NOT_YET, PAGE_OR_PERCENT, YES_FINISHED, SAVE_PAGE, UPDATE_MY_PAGE, pagesOf } from "./clubCopy.js";

// The reader's own library entry for the club's book, with a reading started if there isn't one. Called only when the reader saves.
async function openEntry(bookId) {
  const found = (await lookupLibraryBooks([bookId]))?.items?.find(item => item.book_id === bookId);
  const entryId = found?.entry_id ?? (await ensureLibraryBook(bookId, { is_wanted: true })).id;
  await startReading(entryId);
  const workspace = await getReadingWorkspace(entryId);
  return { entry: workspace.entry, attempt: workspace.current_attempt };
}

// The sheet: a page or a percent, then Save page. Opening it makes no data: the book is added to the shelf and a reading started only when the reader saves.
export default function UpdatePageSheet({ book, onClose, onSaved, onFinished }) {
  const [finishing, setFinishing] = useState(null), [value, setValue] = useState(""), [total, setTotal] = useState(""), [asking, setAsking] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState("");
  async function save(event) {
    event.preventDefault();
    if (pending) return;
    const progress = parseProgress(value);
    if (!progress) { setError(UNREADABLE); return; }
    let pages = book.page_count || null;
    if (progress.unit === "pages") {
      if (!pages) { const asked = Number(total); if (!asking || !Number.isInteger(asked) || asked < 1) { setAsking(true); return; } pages = asked; }
      if (progress.value > pages) { setError(`Your copy has ${pages} pages.`); return; }
    }
    setPending(true); setError("");
    try {
      const { entry, attempt } = await openEntry(book.book_id);
      const result = await updateReadingAttempt(attempt.id, { expected_version: entry.version, progress_unit: progress.unit, progress_value: progress.value,
        ...(progress.unit === "pages" && !attempt.total_pages && pages ? { total_pages: pages } : {}), ...(SEND_PROGRESS_DAY ? { on: localToday() } : {}) });
      onSaved(result);
      if (isLast(progress, attempt.total_pages || pages)) { setFinishing({ attempt, version: result.entry?.version ?? entry.version }); setPending(false); } else onClose();
    } catch { setError("Your progress couldn’t be saved. Please try again."); setPending(false); }
  }
  // The saved page was the last one: the same "Finished the book?" step the progress box offers (Yes, finished / Not yet), with the same finish call.
  async function yes() {
    if (pending) return;
    const today = localToday(), { attempt, version } = finishing;
    setPending(true); setError("");
    try { const result = await updateReadingAttempt(attempt.id, { expected_version: version, state: "finished", ended_on: attempt.started_on && attempt.started_on > today ? attempt.started_on : today }); onFinished(result); }
    catch { setError("Your progress couldn’t be saved. Please try again."); setPending(false); }
  }
  if (finishing) return <Sheet open onClose={() => { if (!pending) onClose(); }} title={FINISHED_THE_BOOK} cancelLabel={NOT_YET} primary={{ label: pending ? "Saving…" : YES_FINISHED, busy: pending, props: { onClick: yes } }}>
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
  </Sheet>;
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={UPDATE_MY_PAGE} primary={{ label: pending ? "Saving…" : SAVE_PAGE, busy: pending, props: { type: "submit", form: "bv-club-page-form" } }}>
    <form id="bv-club-page-form" onSubmit={save} noValidate aria-busy={pending} className="bvb-sheet-form">
      <TextField label={PAGE_OR_PERCENT} id="bv-club-page" inputMode="decimal" autoComplete="off" helper={pagesOf(book.title, book.page_count)} value={value} error={error || undefined} onChange={event => { setValue(event.target.value); setError(""); }} />
      {asking && <TextField label="How many pages in your copy?" id="bv-club-page-total" inputMode="numeric" autoComplete="off" value={total} onChange={event => setTotal(event.target.value)} />}
    </form>
  </Sheet>;
}

