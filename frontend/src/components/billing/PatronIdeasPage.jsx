import { useEffect, useState } from "react";
import { Button, ListRow, ListRows } from "../blocks/index.js";
import { PageHeading } from "../ui-v2/primitives.jsx";
import { getPatronIdeas, votePatronIdea } from "../../api/billing.js";
import PatronSheet from "./PatronSheet.jsx";
import { BECOME_PATRON, SOMETHING_WRONG } from "./billingCopy.js";
import { FOR_PATRONS, VOTE, VOTED, VOTE_HELP, WHAT_NEXT, votes } from "./extrasCopy.js";
import "../../styles/ui-v2/billing.css";

// "What gets built next" (approved by Michael, 16 Dec): Michael's list in his order, never re-sorted; one Vote / Voted pill per idea, a
// second tap takes the vote back. Not a Patron: one line and Become a Patron.
export default function PatronIdeasPage() {
  const [state, setState] = useState({ ideas: null, notPatron: false, error: false }), [patron, setPatron] = useState(false), [busy, setBusy] = useState(null);
  useEffect(() => {
    let live = true;
    getPatronIdeas().then(data => { if (live) setState({ ideas: data.ideas, notPatron: false, error: false }); },
      error => { if (live) setState({ ideas: null, notPatron: error?.status === 403, error: error?.status !== 403 }); });
    return () => { live = false; };
  }, []);
  async function vote(idea) {
    setBusy(idea.id);
    try {
      const saved = await votePatronIdea(idea.id);
      setState(current => ({ ...current, ideas: current.ideas.map(item => item.id === idea.id ? { ...item, votes: saved.votes, mine: saved.mine } : item) }));
    } catch { setState(current => ({ ...current, error: true })); }
    setBusy(null);
  }
  return <section className="bv-container"><div className="bv-settings bvb-billing"><PageHeading title={WHAT_NEXT} />
    {state.notPatron ? <div className="bvb-bill-offer"><p>{FOR_PATRONS}</p><Button kind="primary" onClick={() => setPatron(true)}>{BECOME_PATRON}</Button></div> : <>
      <p className="bvb-shape-sub">{VOTE_HELP}</p>
      {state.error && <p className="bvb-field-error" role="alert">{SOMETHING_WRONG}</p>}
      {state.ideas && <ListRows aria-label={WHAT_NEXT}>{state.ideas.map(idea => <ListRow key={idea.id} title={idea.title} detail={votes(idea.votes)} full
        action={<Button kind={idea.mine ? "secondary" : "text"} size="compact" busy={busy === idea.id} aria-pressed={idea.mine}
          aria-label={`${idea.mine ? VOTED : VOTE}: ${idea.title}`} onClick={() => vote(idea)}>{idea.mine ? VOTED : VOTE}</Button>} />)}</ListRows>}
    </>}
    {patron && <PatronSheet onClose={() => setPatron(false)} />}
  </div></section>;
}
