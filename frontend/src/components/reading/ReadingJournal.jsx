import { useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { getReadingHistory } from "../../api/reading.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import { useRequest } from "../ui-v2/data.js";
import { BookEdge, Button, ListRow, ListRows, Menu, Sheet, TextField } from "../blocks/index.js";
import { Empty } from "../blocks/index.js";
import { currentProgress, pageOf, percentOf } from "./progressInput.js";
import { formatDay } from "./readingDates.js";
import { addNote, editNote, noteMeta, notesOf, removeNote } from "./readingNotes.js";

const stateWord = { finished: "finished", dnf: "stopped", reading: "reading", paused: "paused" };
const SHOWN = 3, SHOWN_DAYS = 5;

// The fore-edge with your progress, one 2px tick under it for every distinct day with a saved page (no labels, decorative), and the line:
// "p. 52 of 360 · 14%" on the left, "started 13 Nov" on the right. A club book also shows the club's read-to mark on the edge.
export function ProgressArea({ attempt, days, title, readTo }) {
  if (!attempt) return null;
  const progress = currentProgress(attempt), total = attempt.total_pages || null;
  const percent = progress ? percentOf(progress, total) : null, page = progress ? pageOf(progress, total) : null;
  const started = formatDay(attempt.started_on);
  const ticks = [...new Set((Array.isArray(days) ? days : []).filter(day => day?.day && day.last_value != null).map(day => {
    const at = day.unit === "percent" ? day.last_value : total ? day.last_value / total * 100 : null;
    return at == null ? null : Math.min(100, Math.max(0, Math.round(at * 10) / 10));
  }).filter(at => at != null && at > 0))];
  const left = progress && (progress.unit === "pages"
    ? <><b>p. {progress.value}</b>{total ? ` of ${total}` : ""}{percent != null ? ` · ${percent}%` : ""}</>
    : <><b>{progress.value}%</b>{page != null ? `, about page ${page} of ${total}` : ""}</>);
  return <div className="bvr-progress">
    <BookEdge value={percent ?? 0} label={`Reading progress for ${title}`} readTo={readTo} />
    {ticks.length > 0 && <div className="bvr-days" aria-hidden="true">{ticks.map(at => <i key={at} style={{ left: `${at}%` }} />)}</div>}
    {(left || started) && <p className="bvr-line"><span>{left}</span>{started && <span>started {started}</span>}</p>}
  </div>;
}

const firstWords = text => { const words = text.split(/\s+/).slice(0, 6).join(" "); return words.length > 48 ? `${words.slice(0, 48)}…` : words; };

function NoteRow({ note, readOnly, onEdit, onDelete }) {
  const meta = noteMeta(note);
  const title = <>{meta && <span className="bvr-note-meta">{meta}</span>}<span className="bvr-note-text">{note.text}</span></>;
  return <ListRow full title={title} action={readOnly ? undefined : <Menu clear label={`Options for note: ${firstWords(note.text)}`} title="Note" items={[{ id: "edit", label: "Edit", onSelect: onEdit }, { id: "delete", label: "Delete", danger: true, onSelect: onDelete }]} />} />;
}

// Notes are kept by page. A field-styled prompt opens the note editor; the three newest notes are rows, the rest are behind See all.
// A saved note can be edited or deleted from its row's menu. A note's "page · day" shows only when that data was stored with it.
export function ReadingNotes({ entry, attempt, readOnly, minVersion = 0, onSaved }) {
  const [sheet, setSheet] = useState(null), [text, setText] = useState(""), [savedVersion, setSavedVersion] = useState(0);
  const command = useReadingCommand("Your note couldn’t be saved. Please try again.");
  const prompt = useRef(null);
  if (!attempt) return null;
  const notes = notesOf(attempt), version = Math.max(entry.version, savedVersion, minVersion);
  const rows = [...notes].reverse();
  const save = (write, done) => command.run(() => write(attempt, version), result => { setSavedVersion(result.entry?.version ?? 0); done?.(); onSaved?.(result); });
  const close = () => { if (!command.pending) setSheet(null); };
  const open = (next, value = "") => { setText(value); setSheet(next); };
  const editing = sheet?.kind === "edit" ? notes.find(note => note.id === sheet.id) : null;
  const list = items => <ListRows>{items.map(note => <NoteRow key={`${note.id}:${note.text}`} note={note} readOnly={readOnly}
    onEdit={() => open({ kind: "edit", id: note.id }, note.text)} onDelete={() => setSheet({ kind: "delete", id: note.id })} />)}</ListRows>;
  return <section className="bvr-section bv-notes" aria-labelledby="bv-notes-title">
    <div className="bvr-head"><h2 id="bv-notes-title">Notes</h2>{rows.length > SHOWN && <Button kind="text" onClick={() => setSheet({ kind: "all" })}>See all</Button>}</div>
    <p className="bvr-sub">Only you can see your notes.</p>
    <button ref={prompt} type="button" className="bvr-prompt bvb-tap" id="bv-note-new" disabled={readOnly} onClick={() => open({ kind: "new" })}>Write a thought about this book</button>
    {rows.length > 0 && list(rows.slice(0, SHOWN))}
    {sheet?.kind === "all" && <Sheet open onClose={() => setSheet(null)} title="Notes" width="list" cancelLabel="Close">{list(rows)}</Sheet>}
    {sheet?.kind === "new" && <Sheet open onClose={close} title="Note" primary={{ label: command.pending ? "Saving…" : "Add note", busy: command.pending, props: { type: "submit", form: "bvr-note-form", disabled: !text.trim() } }}>
      <form id="bvr-note-form" className="bvr-sheet-body" onSubmit={event => { event.preventDefault(); const thought = text.trim(); if (thought) save((current, v) => addNote(current, v, thought), () => setSheet(null)); }}>
        <TextField multiline label="Write a thought about this book" rows={4} maxLength={2000} value={text} onChange={event => setText(event.target.value)} counter={{ value: text.length, max: 2000 }} />
        {command.error && <p role="alert" className="bvr-error">{command.error}</p>}
      </form>
    </Sheet>}
    {editing && <Sheet open onClose={close} title="Note" primary={{ label: command.pending ? "Saving…" : "Save", busy: command.pending, props: { type: "submit", form: "bvr-note-form" } }}>
      <form id="bvr-note-form" className="bvr-sheet-body" onSubmit={event => { event.preventDefault(); save((current, v) => editNote(current, v, editing.id, text), () => setSheet(null)); }}>
        <TextField multiline label="Edit note" rows={4} maxLength={2000} value={text} onChange={event => setText(event.target.value)} counter={{ value: text.length, max: 2000 }} />
        {command.error && <p role="alert" className="bvr-error">{command.error}</p>}
      </form>
    </Sheet>}
    {sheet?.kind === "delete" && <Sheet open onClose={close} title="Delete this note?" primary={{ label: "Delete", danger: true, busy: command.pending, props: { onClick: () => save((current, v) => removeNote(current, v, sheet.id), () => setSheet(null)) } }}>
      <p>This can’t be undone.</p>{command.error && <p role="alert" className="bvr-error">{command.error}</p>}
    </Sheet>}
  </section>;
}

// Everything that happened, newest first, built from what is already saved: five rows, then See all. A row that can be edited opens its editor.
export default function ReadingJournal({ entry, attempt, entryId, workspace, visible, readOnly, onEdit }) {
  const auth = useAuth(), library = useUserBooks(), location = useLocation();
  const [params, setParams] = useSearchParams();
  const [all, setAll] = useState(false);
  const cursor = params.get("history_cursor") || "";
  const history = useRequest(() => getReadingHistory(entryId, cursor), `history:${auth.sessionGeneration}:${entryId}:${cursor}:${library.revision}`, visible);
  function showHistory(next = "") {
    const search = new URLSearchParams(params);
    if (next) search.set("history_cursor", next); else search.delete("history_cursor");
    setParams(search, { state: location.state });
  }
  const lines = [];
  const add = (key, day, text, edit) => lines.push({ key, day: typeof day === "string" ? day.slice(0, 10) : "", text, edit, order: lines.length });
  if (attempt) {
    if (["finished", "dnf"].includes(attempt.state)) add("finished", attempt.ended_on, attempt.state === "dnf" ? "Stopped" : "Finished", { kind: "progress", attempt });
    if (attempt.state === "paused") add("paused", attempt.updated_at, "Paused", { kind: "progress", attempt });
    if (attempt.started_on) add("started", attempt.started_on, "Started", { kind: "progress", attempt });
  }
  // Days with saved progress, from the workspace's `progress_days`: {day, unit, first_value, last_value}. Walked oldest to newest: a day
  // starts where the one before it ended (its own first value on the first day, or after a change of unit), so a day with a single save
  // still shows its movement. A day where nothing moved against the one before says nothing.
  const days = workspace?.progress_days;
  let before = null;
  const walked = (Array.isArray(days) ? days : []).filter(item => item?.day && item.first_value != null && item.last_value != null).sort((a, b) => a.day.localeCompare(b.day));
  for (const { day: on, unit, first_value, last_value: to } of walked) {
    const from = before && before.unit === unit ? before.value : first_value;
    before = { unit, value: to };
    if (from === to) continue;
    const mark = value => unit === "percent" ? `${value}%` : value;
    add(`day-${on}`, on, unit === "percent" ? `${mark(from)} to ${mark(to)}` : `Page ${from} to ${to}`);
  }
  if (entry?.save_note) add("saved", entry.created_at, `Saved it: ${entry.save_note}`, { kind: "save_note" });
  for (const past of history.data?.items || []) {
    if (past.id === attempt?.id) continue;
    const day = past.ended_on || past.started_on, year = day ? day.slice(0, 4) : "";
    add(`past-${past.id}`, day, `Read before${year ? `: ${year}` : ""}, ${stateWord[past.state] || past.state}`, { kind: "progress", attempt: past });
  }
  lines.sort((a, b) => (b.day || "").localeCompare(a.day || "") || a.order - b.order);
  const more = lines.length > SHOWN_DAYS || Boolean(cursor) || Boolean(history.data?.next_cursor);
  if (!lines.length && !history.error) return null;
  const row = line => <ListRow key={line.key} full title={line.text} detail={line.day ? formatDay(line.day, { journal: true }) : undefined}
    {...(line.edit && !readOnly ? { chevron: true, onClick: () => { setAll(false); onEdit(line.edit.kind, line.edit.attempt); } } : {})} />;
  return <section className="bvr-section bv-journal" aria-labelledby="bv-journal-title" hidden={!visible}>
    <div className="bvr-head"><h2 id="bv-journal-title">Your reading</h2>{more && <Button kind="text" onClick={() => setAll(true)}>See all</Button>}</div>
    {history.error ? <Empty error title="Your history couldn’t load." onRetry={history.retry}>Your records haven’t changed.</Empty> : null}
    {lines.length > 0 && <ListRows>{lines.slice(0, SHOWN_DAYS).map(row)}</ListRows>}
    {all && <Sheet open onClose={() => setAll(false)} title="Your reading" width="list" cancelLabel="Close">
      <ListRows>{lines.map(row)}</ListRows>
      <div className="bvr-pager">{cursor && <Button kind="secondary" onClick={() => showHistory()}>First readings</Button>}{history.data?.next_cursor && <Button kind="secondary" onClick={() => showHistory(history.data.next_cursor)}>Older readings</Button>}</div>
    </Sheet>}
  </section>;
}
