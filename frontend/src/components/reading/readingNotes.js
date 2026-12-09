import { createNote, deleteNote, updateNote } from "../../api/reading.js";
import { formatDay } from "./readingDates.js";

// The one place that knows how a reading's notes are stored. The reading response carries `notes: [{id, text, written_at, edited_at,
// progress_unit, progress_value}]`, each written, edited and deleted on its own; the server records the page a note was written at. The old
// single `note` string is only a compatibility join of those, so it is read only when `notes` is missing (older responses).

// Notes in the order written, oldest first. A reader's text is never changed here.
export function notesOf(attempt) {
  if (Array.isArray(attempt?.notes)) return attempt.notes.map(({ id, text, written_at = null, edited_at = null, progress_unit = null, progress_value = null }) => ({ id, text, written_at, edited_at, progress_unit, progress_value }));
  return String(attempt?.note || "").split(/\n\s*\n/).map(part => part.trim()).filter(Boolean)
    .map((text, index) => ({ id: index, text, written_at: null, edited_at: null, progress_unit: null, progress_value: null }));
}

// The line above a note, "p. 380 · 7 Dec" ("40% · 7 Dec" for a percent). A note moved from the old single text has no page, so it shows its
// day alone; with neither there is no line and no empty space.
export function noteMeta(note) {
  const day = note.written_at ? formatDay(note.written_at, { journal: true }) : "";
  const page = note.progress_value != null ? (note.progress_unit === "percent" ? `${note.progress_value}%` : `p. ${note.progress_value}`) : "";
  return [page, day].filter(Boolean).join(" · ") || null;
}

export const addNote = (attempt, requestId, text) => createNote(attempt.id, requestId, text.trim());
export const removeNote = id => deleteNote(id);
// Saving an emptied note removes it.
export const editNote = (id, text) => (text.trim() ? updateNote(id, text.trim()) : deleteNote(id));
