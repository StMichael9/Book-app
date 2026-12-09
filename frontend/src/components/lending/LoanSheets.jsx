import { useId, useRef, useState } from "react";
import { createLoan, updateLoan } from "../../api/loans.js";
import { Cover, Sheet, TextField } from "../blocks/index.js";
import { errorText } from "../ui-v2/data.js";

const COPY = {
  lent: { title: "Lend this book", who: "Who’s borrowing it?", due: "Due back (optional)", save: "Lend" },
  borrowed: { title: "I borrowed this", who: "Who lent it to you?", due: "Give back by (optional)", save: "Save" },
};

function BookLine({ book }) {
  return <div className="bvr-book-line"><Cover size="xs" book={{ title: book.title, cover_image_url: book.cover_image_url, authors: book.authors || [] }} /><p>{book.title}</p></div>;
}

// Lend, Borrow and Edit share one form, on the Sheet block. The request id is made when the sheet opens, so a retry sends the same one.
export function LoanSheet({ mode, loan, book, entryId, bookId, onClose, onSaved, onShare }) {
  const direction = loan?.direction || mode, copy = COPY[direction], form = useId();
  const [name, setName] = useState(loan?.person_name || ""), [due, setDue] = useState(loan?.due_on || "");
  const [pending, setPending] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(null);
  const requestId = useRef(crypto.randomUUID()), nameField = useRef(null), dueField = useRef(null);
  const [nameError, setNameError] = useState(""), [dueError, setDueError] = useState("");
  const editing = Boolean(loan), title = editing ? "Edit" : copy.title;
  async function submit(event) {
    event.preventDefault();
    const person = name.trim();
    if (pending) return;
    // An empty name sends nothing: the field says so and takes focus.
    if (!person) { setNameError("Add a name."); nameField.current?.focus(); return; }
    setPending(true); setError(""); setDueError("");
    try {
      if (editing) {
        const body = {};
        if (person !== loan.person_name) body.person_name = person;
        if ((due || null) !== (loan.due_on || null)) body.due_on = due || null;
        if (Object.keys(body).length) await updateLoan(loan.id, body);
        await onSaved(); onClose();
        return;
      }
      const created = await createLoan({ request_id: requestId.current, direction, person_name: person, ...(due ? { due_on: due } : {}),
        ...(entryId ? { entry_id: entryId } : { book_id: bookId }) });
      await onSaved(created);
      if (direction === "lent") setSaved(created); else onClose();
    } catch (failure) {
      // A due date before the start is the date field's own problem, not a general failure.
      if (failure?.status === 422 && failure.detail?.code === "due_before_start") { setDueError("Pick a date after today."); dueField.current?.focus(); }
      else setError(errorText(failure, "Please try again."));
    } finally { setPending(false); }
  }
  if (saved) return <Sheet open onClose={onClose} title={title} cancelLabel="Not now" primary={{ label: `Send ${saved.person_name} a link`, props: { onClick: () => { onClose(); onShare(saved, "send"); } } }}>
    <div className="bvr-sheet-body"><BookLine book={book} /><p><strong>Lent to {saved.person_name}</strong></p><p className="bvr-sub">Want {saved.person_name} to have a link to it?</p></div>
  </Sheet>;
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={title} primary={{ label: editing ? "Save" : copy.save, busy: pending, props: { type: "submit", form } }}>
    <form id={form} className="bvr-sheet-body" onSubmit={submit} noValidate>
      <BookLine book={book} />
      <TextField ref={nameField} autoFocus label={copy.who} value={name} maxLength={80} autoComplete="off" error={nameError} helper={direction === "lent" ? "Only you can see this name." : undefined}
        onChange={event => { setName(event.target.value); setNameError(""); }} />
      <TextField ref={dueField} label={copy.due} type="date" value={due} error={dueError} onChange={event => { setDue(event.target.value); setDueError(""); }} />
      {error && <p role="alert" className="bvr-error">{error}</p>}
    </form>
  </Sheet>;
}

// Without Web Share the message is shown to copy.
export function MessageSheet({ title, text, onClose }) {
  const [copied, setCopied] = useState(false), field = useRef(null);
  async function copy() {
    try { await navigator.clipboard.writeText(text); } catch { field.current?.select(); document.execCommand?.("copy"); }
    setCopied(true);
  }
  return <Sheet open onClose={onClose} title={title} cancelLabel="Close" primary={{ label: copied ? "Copied" : "Copy message", props: { onClick: copy } }}>
    <div className="bvr-sheet-body"><TextField ref={field} multiline labelHidden readOnly rows={5} label={title} value={text} onFocus={event => event.currentTarget.select()} onChange={() => {}} /></div>
    <p className="bv-sr-only" role="status">{copied ? "Copied" : ""}</p>
  </Sheet>;
}
