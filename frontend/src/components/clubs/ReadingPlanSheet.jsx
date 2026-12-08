import { useState } from "react";
import { addCheckpoint, deleteCheckpoint, updateClubBook } from "../../api/clubs.js";
import { ChipChoiceGroup, ListRow, ListRows, Sheet, TextField } from "../blocks/index.js";
import { localToday } from "../reading/localToday.js";
import { addDays, positionLabel, shortDate, splitPlan } from "./clubFormat.js";
import { CANCEL, FINISH_BY, PLAN_HELP, READING_PLAN, SAVE_PLAN, SKIP, SPLIT_INTO, parts as partsLabel, part, endBy, toPage } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";
const WEEKS = 4, DEFAULT_PARTS = 4;

// The reading plan of the book being read: "Finish by" and "Split into" give evenly spaced parts, previewed as they will be saved. Right after
// "Read it now" it is filled in for you (four weeks, four parts) and can be skipped; "Save plan" replaces the book's checkpoints and sets its end date.
export default function ReadingPlanSheet({ clubId, book, fresh = false, onClose, onChanged }) {
  const today = localToday();
  const existing = book.checkpoints?.length ? book.checkpoints.length + 1 : DEFAULT_PARTS;
  const [finish, setFinish] = useState(!fresh && book.ends_on && book.ends_on >= today ? book.ends_on : addDays(today, WEEKS * 7));
  const [count, setCount] = useState(fresh ? DEFAULT_PARTS : Math.min(8, existing));
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const rows = splitPlan({ start: today, finish, parts: count, pageCount: book.page_count });
  async function save() {
    if (pending || !finish) return;
    setPending(true); setError("");
    try {
      for (const point of book.checkpoints || []) await deleteCheckpoint(clubId, book.id, point.id);
      for (const row of rows.filter(item => !item.last)) await addCheckpoint(clubId, book.id, { unit: row.unit, value: row.value, due_on: row.due_on });
      await updateClubBook(clubId, book.id, { ends_on: finish });
      onChanged(); onClose();
    } catch {
      setError(SAVE_FAILED); setPending(false); onChanged();
    }
  }
  const leave = () => { onChanged(); onClose(); };
  return <Sheet open onClose={() => { if (!pending) leave(); }} title={READING_PLAN} cancelLabel={fresh ? SKIP : CANCEL} primary={{ label: SAVE_PLAN, busy: pending, props: { disabled: !finish, onClick: save } }}>
    <div className="bvb-sheet-form">
      <TextField label={FINISH_BY} id="bv-plan-finish" type="date" min={today} value={finish} onChange={event => setFinish(event.target.value)} />
      <div><p className="bvb-field-label">{SPLIT_INTO}</p><ChipChoiceGroup label={SPLIT_INTO} name="plan-parts" value={String(count)} onChange={value => setCount(Number(value))} options={Array.from({ length: 8 }, (_, index) => ({ value: String(index + 1), label: partsLabel(index + 1) }))} /><p className="bvb-shape-sub">{PLAN_HELP}</p></div>
      <ListRows aria-label={READING_PLAN}>{rows.map(row => <ListRow key={row.number} title={part(row.number)} value={row.last ? endBy(shortDate(row.due_on)) : toPage(positionLabel(row.unit, row.value), shortDate(row.due_on))} />)}</ListRows>
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </div>
  </Sheet>;
}
