import { useState } from "react";
import { Link } from "react-router-dom";
import { updateLoan } from "../../api/loans.js";
import { BookCover, Button } from "../ui-v2/primitives.jsx";
import { Button as BlockButton, Cover, ListRow, ListRows } from "../blocks/index.js";
import { errorText } from "../ui-v2/data.js";
import { ON_LOAN_EMPTY } from "../ui-v2/findabilityCopy.js";
import { useLoanShare } from "./loanShare.jsx";
import { day, who } from "./loanText.js";
import "../../styles/ui-v2/lending.css";

const dueLine = loan => `${who(loan)}${loan.due_on ? ` · ${loan.direction === "lent" ? "due back" : "give back by"} ${day(loan.due_on)}` : ""}`;
const bookOf = loan => ({ title: loan.title, cover_image_url: loan.cover_image_url ?? null, authors: (loan.authors || []).map(name => ({ name })) });

// A loan as a row: a 56px cover (a private book has none, so the jacket shows), the title, who and when, and Overdue.
// Only an overdue loan carries an action here; the rest happens in the book's own loan block.
function Row({ loan, onChanged, onError, sharing }) {
  const [busy, setBusy] = useState(false);
  async function act() {
    setBusy(true);
    try {
      if (loan.direction === "lent") await sharing.share(loan, "remind", loan.title); else await updateLoan(loan.id, { ended: true });
      onChanged();
    } catch (failure) { onError(errorText(failure, "Please try again.")); } finally { setBusy(false); }
  }
  return <li className="bv-onloan-row">
    <div className="bv-onloan-cover"><BookCover book={bookOf(loan)} size="small" decorative /></div>
    <div>
      <p className="bv-onloan-title"><Link to={`/my-books/${loan.entry_id}`}>{loan.title}</Link></p>
      <p className="bv-muted">{dueLine(loan)}{loan.overdue && <span className="bv-loan-chip">Overdue</span>}</p>
      {loan.overdue && <Button variant="quiet" className="bv-inline-action" disabled={busy} onClick={act}>{loan.direction === "lent" ? `Remind ${loan.person_name}` : "Given back"}</Button>}
    </div>
  </li>;
}

function List({ loans, onChanged, label }) {
  const sharing = useLoanShare(), [error, setError] = useState("");
  return <>
    <ul aria-label={label}>{loans.map(loan => <Row key={loan.id} loan={loan} sharing={sharing} onChanged={() => { setError(""); onChanged(); }} onError={setError} />)}</ul>
    {error && <p role="alert" className="bv-field-error">{error}</p>}
    {sharing.sheet}
  </>;
}

// One overdue loan as a list row: cover, title, who and when with Overdue in rust, and one compact text button.
function HomeRow({ loan, onChanged, onError, sharing }) {
  const [busy, setBusy] = useState(false);
  async function act() {
    setBusy(true);
    try {
      if (loan.direction === "lent") await sharing.share(loan, "remind", loan.title); else await updateLoan(loan.id, { ended: true });
      onChanged();
    } catch (failure) { onError(errorText(failure, "Please try again.")); } finally { setBusy(false); }
  }
  return <ListRow full lead={<Cover book={bookOf(loan)} size="xs" />} title={<Link to={`/my-books/${loan.entry_id}`}>{loan.title}</Link>}
    detail={<>{dueLine(loan)} · <span className="bv-home-late">Overdue</span></>}
    action={<BlockButton kind="text" size="compact" busy={busy} onClick={act}>{loan.direction === "lent" ? `Remind ${loan.person_name}` : "Given back"}</BlockButton>} />;
}

// Home: only when something is overdue, and only the overdue loans. With nothing overdue there is no section at all.
export function OnLoanHome({ loans, onChanged }) {
  const sharing = useLoanShare(), [error, setError] = useState("");
  const overdue = loans.filter(loan => loan.overdue);
  if (!overdue.length) return null;
  return <section className="bv-home-section" aria-labelledby="bv-onloan-title"><div className="bv-home-head"><h2 id="bv-onloan-title">On loan</h2></div>
    <ListRows className="bv-home-loans" aria-label="Overdue loans">{overdue.map(loan => <HomeRow key={loan.id} loan={loan} sharing={sharing} onChanged={() => { setError(""); onChanged(); }} onError={setError} />)}</ListRows>
    {error && <p role="alert" className="bv-home-error">{error}</p>}
    {sharing.sheet}
  </section>;
}

// My Books: every open loan, in place of the paged list.
export function OnLoanView({ loans, ready, onChanged }) {
  return <section className="bv-onloan bv-onloan--view" aria-label="On loan">{!ready ? null : loans.length ? <List loans={loans} onChanged={onChanged} label="On loan" /> : <p className="bv-muted">{ON_LOAN_EMPTY}</p>}</section>;
}
