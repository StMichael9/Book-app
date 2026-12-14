import { useState } from "react";
import { updateReadingAttempt } from "../../api/reading.js";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import { Chip, ChipRow } from "../blocks/index.js";
import AddToProfile from "../profile/AddToProfile.jsx";

// "How was it?": three private reactions as chips. One tap saves at once, another chip changes it, the pressed one clears it.
// Nobody else ever sees them. The heading takes focus when a finish has just happened (`headingRef`).
const REACTIONS = [["loved", "Loved it"], ["liked", "Liked it"], ["not_for_me", "Not for me"]];

export default function ReadingReaction({ entry, attempt, readOnly, minVersion = 0, onSaved, headingRef }) {
  const command = useReadingCommand();
  const [savedVersion, setSavedVersion] = useState(0), [local, setLocal] = useState({ base: null, value: undefined });
  const version = Math.max(entry.version, savedVersion, minVersion);
  const shown = local.base === attempt.reaction && local.value !== undefined ? local.value : attempt.reaction;
  const pick = value => {
    const next = shown === value ? null : value;
    command.run(() => updateReadingAttempt(attempt.id, { expected_version: version, reaction: next }), result => {
      setSavedVersion(result.entry?.version ?? 0); setLocal({ base: result.attempt?.reaction ?? null, value: next }); onSaved?.(result);
    });
  };
  return <div className="bvr-done">
    <h2 id={`bvr-how-${attempt.id}`} ref={headingRef} tabIndex={-1}>How was it?</h2>
    <ChipRow label="How was it?" aria-labelledby={`bvr-how-${attempt.id}`}>
      {REACTIONS.map(([value, label]) => <Chip key={value} selected={shown === value} disabled={readOnly || command.pending} onClick={() => pick(value)}>{label}</Chip>)}
    </ChipRow>
    {command.error && <p role="alert" className="bvr-error">{command.error}</p>}
    <AddToProfile bookId={entry.book_id} readOnly={readOnly} />
  </div>;
}
