import { useState } from "react";
import { Sheet, TextField } from "../blocks/index.js";
import { useProfile } from "../profile/profileState.js";
import { codeOf } from "./clubFormat.js";

// A name is needed to start, join or post in a club. The server answers 409 `name_required` when the reader has none; the sheet asks once and the
// action is tried again with the name. Wording approved by Michael (10 Dec).
export const NAME_SHEET_TITLE = "Your name in clubs";
export const NAME_SHEET_LINE = "Club members see this name. You can change it any time in Settings.";
export const NAME_LABEL = "Your name";
const NAME_EMPTY = "Add a name.", NAME_RESERVED = "Pick a different name.", NAME_CHARACTERS = "Use letters, numbers, spaces and ' - . only.", NAME_LONG = "Keep it to 40 characters.";
const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// What is wrong with a name, in words, before the server is asked.
export function nameProblem(value) {
  const name = value.trim().replace(/\s+/g, " ");
  if (!name) return NAME_EMPTY;
  if (name.length > 40) return NAME_LONG;
  return "";
}
// What the server's refusal means. `null` when it was not about the name.
export function nameFailure(failure) {
  const code = codeOf(failure) || failure?.detail;
  if (code === "display_name_reserved") return NAME_RESERVED;
  if (code === "display_name_invalid") return NAME_CHARACTERS;
  if (code === "name_required") return NAME_EMPTY;
  return null;
}
export const needsName = failure => failure?.status === 409 && codeOf(failure) === "name_required";

// The sheet. `action` is the primary's label ("Start club", "Join club", "Post"); `onSubmit(name)` does the action again and throws if it fails.
export function ClubNameSheet({ action, initial = "", onClose, onSubmit, explain }) {
  const [name, setName] = useState(initial), [error, setError] = useState(""), [pending, setPending] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    const problem = nameProblem(name);
    if (problem) { setError(problem); return; }
    setPending(true); setError("");
    try { await onSubmit(name.trim().replace(/\s+/g, " ")); }
    catch (failure) { setError(nameFailure(failure) || explain?.(failure) || SAVE_FAILED); setPending(false); }
  }
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={NAME_SHEET_TITLE} primary={{ label: action, busy: pending, props: { type: "submit", form: "bv-club-name-form" } }}>
    <form id="bv-club-name-form" onSubmit={submit} noValidate aria-busy={pending} className="bvb-sheet-form">
      <p className="bvb-shape-sub">{NAME_SHEET_LINE}</p>
      <TextField label={NAME_LABEL} id="bv-club-your-name" value={name} maxLength={60} autoComplete="nickname" autoFocus error={error || undefined} onChange={event => { setName(event.target.value); setError(""); }} />
    </form>
  </Sheet>;
}

// `withName(action, run, { saveFirst, explain })`: runs `run()`. If the server wants a name, the sheet opens and `run(name)` is called from it.
// `saveFirst` saves the name to the profile before that second call (a post carries no name of its own). Resolves `true` when `run` finished,
// `false` when the sheet was opened (the caller's own busy state can end), and throws any other failure for the caller to word.
export function useClubName() {
  const profile = useProfile(), [ask, setAsk] = useState(null);
  const initial = profile?.profile?.handle || "";
  async function withName(action, run, options = {}) {
    try { await run(); return true; }
    catch (failure) {
      if (!needsName(failure)) throw failure;
      setAsk({ action, run, ...options });
      return false;
    }
  }
  const sheet = ask ? <ClubNameSheet action={ask.action} initial={initial} explain={ask.explain} onClose={() => setAsk(null)}
    onSubmit={async name => { if (ask.saveFirst) await profile.save({ display_name: name }); await ask.run(name); setAsk(null); }} /> : null;
  return { withName, sheet };
}
