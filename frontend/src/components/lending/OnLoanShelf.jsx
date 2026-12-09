import { useState } from "react";
import { Link } from "react-router-dom";
import { updateLoan } from "../../api/loans.js";
import { Button, Cover, Empty, ListRow, ListRows } from "../blocks/index.js";
import { errorText } from "../ui-v2/data.js";
import { useLoanShare } from "./loanShare.jsx";
import { day, who } from "./loanText.js";

const dueLine = loan => `${who(loan)}${loan.due_on ? ` · ${loan.direction === "lent" ? "due back" : "give back by"} ${day(loan.due_on)}` : ""}`;
const bookOf = loan => ({ title: loan.title, cover_image_url: loan.cover_image_url ?? null, authors: (loan.authors || []).map(name => ({ name })) });

// A loan as a row: a small cover (a private book has none, so the jacket shows), the title, who and when, and Overdue in rust.
// Only an overdue loan carries an action here (one compact text button); the rest happens in the book's own loan block.
function Row({ loan, onChanged, onError, sharing }) {
  const [busy, setBusy] = useState(false);
  async function act() {
    setBusy(true);
    try {
      if (loan.direction === "lent") await sharing.share(loan, "remind", loan.title); else await updateLoan(loan.id, { ended: true });
      onChanged();
    } catch (failure) { onError(errorText(failure, "Please try again.")); } finally { setBusy(false); }
  }
  const detail = <>{dueLine(loan)}{loan.overdue && <> · <span className="bv-mybooks-late">Overdue</span></>}</>;
  const lead = <Cover book={bookOf(loan)} size="xs" />;
  if (!loan.overdue) return <ListRow full lead={lead} title={loan.title} detail={detail} to={`/my-books/${loan.entry_id}`} />;
  return <ListRow full lead={lead} title={<Link to={`/my-books/${loan.entry_id}`}>{loan.title}</Link>} detail={detail}
    action={<Button kind="text" size="compact" busy={busy} onClick={act}>{loan.direction === "lent" ? `Remind ${loan.person_name}` : "Given back"}</Button>} />;
}

// My Books: every open loan, in place of the paged list.
export function OnLoanView({ loans, ready, onChanged }) {
  const sharing = useLoanShare(), [error, setError] = useState("");
  return <section aria-label="On loan">{!ready ? null : loans.length
    ? <><ListRows aria-label="On loan">{loans.map(loan => <Row key={loan.id} loan={loan} sharing={sharing} onChanged={() => { setError(""); onChanged(); }} onError={setError} />)}</ListRows>
      {error && <p role="alert" className="bv-mybooks-error">{error}</p>}
      {sharing.sheet}</>
    : <Empty title="Nothing on loan.">Open a book you own and tap Lend to keep track of who has it.</Empty>}</section>;
}
