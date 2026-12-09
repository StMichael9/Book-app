import { useCallback, useEffect, useState } from "react";
import { listLoans } from "../../api/loans.js";

// The loans of one entry: the open ones and the last five closed. `entryId` is null for a book not on the shelf.
export function useLoans(entryId) {
  const [state, setState] = useState({ entryId: null, open: [], past: [] }), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!entryId) return undefined;
    let active = true;
    Promise.all([listLoans({ entry_id: entryId, state: "open" }), listLoans({ entry_id: entryId, state: "closed", limit: 5 })])
      .then(([open, past]) => { if (active) setState({ entryId, open: open.items || [], past: past.items || [] }); }, () => {});
    return () => { active = false; };
  }, [entryId, attempt]);
  const current = state.entryId === entryId;
  return { open: current ? state.open : [], past: current ? state.past : [], ready: !entryId || current, reload: useCallback(() => setAttempt(value => value + 1), []) };
}
