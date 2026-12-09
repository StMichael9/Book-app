import { updateReadingAttempt } from "../../api/reading.js";
import { currentProgress } from "./progressInput.js";
import { localToday } from "./localToday.js";
import { formatDay } from "./readingDates.js";

// The one place that knows how a reading's notes are stored. Today a reading keeps a single `attempt.note`, and paragraphs are
// separated by a blank line. When per-note storage lands (attempt.notes, with POST/PATCH/DELETE endpoints) only this file changes:
// the cards render from notesOf() and save through addNote / editNote / removeNote.

// Notes in the order written, oldest first: {id, text, meta, raw, written_at, progress_unit, progress_value}. The id is the paragraph's place for now.
// Until per-note storage lands, a note keeps where and when it was written as the first line of its paragraph ("p. 380 · 7 Dec"); `text` is the
// reader's words without it and `raw` is the paragraph as stored. Notes written before this have no such line.
const META = /^((p\. \d+|\d+%)( · \d{1,2} [A-Z][a-z]{2}( \d{4})?)?|\d{1,2} [A-Z][a-z]{2}( \d{4})?)\n/;
export function notesOf(attempt) {
  return String(attempt?.note || "").split(/\n\s*\n/).map(part => part.trim()).filter(Boolean)
    .map((raw, index) => { const found = META.exec(raw); return { id: index, raw, text: found ? raw.slice(found[0].length).trim() : raw, meta: found ? found[1] : null, written_at: null, progress_unit: null, progress_value: null }; });
}

// The "page · day" line above a note: the stored one, or a date and page kept with the note, otherwise null (no line, no empty space).
export function noteMeta(note) {
  if (note.meta) return note.meta;
  const day = note.written_at ? formatDay(note.written_at) : "";
  const page = note.progress_value != null ? (note.progress_unit === "percent" ? `${note.progress_value}%` : `page ${note.progress_value}`) : "";
  return [day, page].filter(Boolean).join(" · ") || null;
}

const join = raws => (raws.length ? raws.join("\n\n") : null);
const send = (attempt, version, raws) => updateReadingAttempt(attempt.id, { expected_version: version, note: join(raws) });
const metaNow = attempt => {
  const progress = currentProgress(attempt);
  return [progress && (progress.unit === "percent" ? `${progress.value}%` : `p. ${progress.value}`), formatDay(localToday(), { journal: true })].filter(Boolean).join(" · ");
};

export const addNote = (attempt, version, text) => send(attempt, version, [...notesOf(attempt).map(note => note.raw), `${metaNow(attempt)}\n${text.trim()}`]);
export const removeNote = (attempt, version, id) => send(attempt, version, notesOf(attempt).filter(note => note.id !== id).map(note => note.raw));
// Saving an emptied note removes it; an edited note keeps its page and day.
export const editNote = (attempt, version, id, text) => text.trim()
  ? send(attempt, version, notesOf(attempt).map(note => note.id === id ? `${note.meta ? `${note.meta}\n` : ""}${text.trim()}` : note.raw))
  : removeNote(attempt, version, id);
