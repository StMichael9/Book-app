import { useState } from "react";
import { ensureLibraryBook, getReadingWorkspace, lookupLibraryBooks, updateReadingAttempt } from "../../api/reading.js";
import { startReading } from "../reading/home/homeLogic.js";
import { localToday } from "../reading/localToday.js";
import { SEND_PROGRESS_DAY, UNREADABLE, parseProgress } from "../reading/progressInput.js";
import { Sheet, TextField } from "../blocks/index.js";
import { PAGE_OR_PERCENT, SAVE_PAGE, UPDATE_MY_PAGE, pagesOf } from "./clubCopy.js";

// The reader's own library entry for the club's book, with a reading started if there isn't one. Called only when the reader saves.
async function openEntry(bookId) {
  const found = (await lookupLibraryBooks([bookId]))?.items?.find(item => item.book_id === bookId);
  const entryId = found?.entry_id ?? (await ensureLibraryBook(bookId, { is_wanted: true })).id;
  await startReading(entryId);
  const workspace = await getReadingWorkspace(entryId);
  return { entry: workspace.entry, attempt: workspace.current_attempt };
}

// The sheet: a page or a percent, then Save page. Opening it makes no data: the book is added to the shelf and a reading started only when the reader saves.
export default function UpdatePageSheet({ book, onClose, onSaved }) {
  const [value, setValue] = useState(""), [total, setTotal] = useState(""), [asking, setAsking] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState("");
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
    } catch { setError("Your progress couldn’t be saved. Please try again."); setPending(false); }
  }
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={UPDATE_MY_PAGE} primary={{ label: pending ? "Saving…" : SAVE_PAGE, busy: pending, props: { type: "submit", form: "bv-club-page-form" } }}>
    <form id="bv-club-page-form" onSubmit={save} noValidate aria-busy={pending} className="bvb-sheet-form">
      <TextField label={PAGE_OR_PERCENT} id="bv-club-page" inputMode="decimal" autoComplete="off" helper={pagesOf(book.title, book.page_count)} value={value} error={error || undefined} onChange={event => { setValue(event.target.value); setError(""); }} />
      {asking && <TextField label="How many pages in your copy?" id="bv-club-page-total" inputMode="numeric" autoComplete="off" value={total} onChange={event => setTotal(event.target.value)} />}
    </form>
  </Sheet>;
}

