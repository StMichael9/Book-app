import { useId, useState } from "react";
import { updateLibraryEntry, updateReadingAttempt } from "../../api/reading.js";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import { Button, Sheet, TextField } from "../blocks/index.js";
import { draftFields } from "./readingDraftState.js";

// The dates and page count (or the save reason) of one reading, in a sheet with one action bar. An unsaved draft is kept for the session.
export default function ReadingEditor({ draft, historical, readOnly, canReopen, onChange, onSaved, onClose, onReload, onRemove }) {
  const command = useReadingCommand();
  const form = useId();
  const [fields, setFields] = useState(() => draft.values || draftFields(draft));
  const isProgress = draft.kind === "progress";
  const title = isProgress ? "Edit dates" : "Saved it";
  const terminal = ["finished", "dnf"].includes(draft.attempt?.state);
  const baseline = draftFields(draft);
  const dirty = Object.keys(fields).some(key => String(fields[key]) !== String(baseline[key]));

  function edit(name, value) {
    const next = { ...fields, [name]: value };
    setFields(next);
    // Native numeric inputs yield strings; an unchanged number is not a draft.
    onChange(Object.keys(next).some(key => String(next[key]) !== String(baseline[key])) ? { ...draft, values: next } : null);
  }
  function submit(event) {
    event.preventDefault();
    command.run(async () => {
      if (!isProgress) return { entry: await updateLibraryEntry(draft.entry.id, { expected_version: draft.version, save_note: fields.text || null }) };
      return updateReadingAttempt(draft.attempt.id, { expected_version: draft.version, total_pages: fields.total === "" ? null : Number(fields.total), started_on: fields.started || null,
        ...(terminal ? { ended_on: fields.ended || null } : {}) });
    }, onSaved);
  }
  return <Sheet open focusTitle onClose={() => { if (!command.pending) onClose(); }} title={historical && isProgress ? "Selected reading" : title} cancelLabel="Close"
    primary={{ label: command.pending ? "Saving…" : "Save", busy: command.pending, props: { type: "submit", form, disabled: readOnly } }}>
    <form id={form} className="bvr-sheet-body bv-reading-draft" onSubmit={submit} aria-busy={command.pending}>
      <fieldset className="bvr-fields" disabled={readOnly || command.pending}>
        {isProgress ? <>
          <TextField label="Total pages (optional)" type="number" min="1" step="1" value={fields.total} onChange={event => edit("total", event.target.value)} />
          <TextField label="Started on (optional)" type="date" value={fields.started} onChange={event => edit("started", event.target.value)} />
          {terminal && <TextField label="Ended on (optional)" type="date" value={fields.ended} onChange={event => edit("ended", event.target.value)} />}
        </> : <TextField multiline rows={4} label="Save reason (optional)" maxLength={500} value={fields.text} onChange={event => edit("text", event.target.value)} counter={{ value: fields.text.length, max: 500 }} />}
      </fieldset>
      {canReopen && <div><Button kind="text" disabled={dirty || command.pending} onClick={() => command.run(() => updateReadingAttempt(draft.attempt.id, { expected_version: draft.version, state: "reading" }), onSaved)}>Reopen selected reading</Button>{dirty && <p className="bvr-sub">Save your changes before reopening this reading.</p>}</div>}
      {onRemove && <div><Button kind="text" tone="danger" disabled={readOnly || command.pending} onClick={onRemove}>Delete this reading</Button></div>}
      {command.error && <div role="alert" className="bvr-notice"><p>{command.error} Your draft is still here.</p><Button kind="text" disabled={command.pending} onClick={onReload}>Load saved version</Button><p className="bvr-sub">This replaces this draft with the saved version. Copy any text you want to keep first.</p></div>}
    </form>
  </Sheet>;
}
