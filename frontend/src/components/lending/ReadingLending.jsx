import { useCallback, useState } from "react";
import { deleteLoan, revokeLoanShare, updateLoan } from "../../api/loans.js";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { Button, ListRow, ListRows, Menu, Sheet } from "../blocks/index.js";
import { errorText } from "../ui-v2/data.js";
import { LoanSheet } from "./LoanSheets.jsx";
import { useLoans } from "./useLoans.js";
import { useLoanShare } from "./loanShare.jsx";
import { readShelfAfterLoan } from "./loanShelf.js";
import { orderLoans, pastLine, sinceLine, who } from "./loanText.js";

// Lending on the reading page: Lend this book and I borrowed this are items in the page's ⋯ menu and open on the Sheet block. A book that
// is out (or borrowed) shows as a row under Your reading, with Returned and the link actions. Nothing here is on the page until there is a loan.
export function useReadingLending({ entry, book }) {
  const library = useUserBooks();
  const entryId = entry?.id ?? null, bookId = entry?.book_id ?? null;
  const loans = useLoans(entryId);
  const [sheet, setSheet] = useState(null), [confirming, setConfirming] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const { reload } = loans;
  async function run(action) {
    setBusy(true); setError("");
    try { await action(); } catch (failure) { setError(errorText(failure, "Please try again.")); } finally { setBusy(false); }
  }
  // A loan made on a book that isn't on the shelf yet adds it, so the shelf state is read again.
  const saved = useCallback(async created => {
    if (!entryId && created?.entry_id) await readShelfAfterLoan(library, bookId);
    reload();
  }, [entryId, bookId, library, reload]);
  const sharing = useLoanShare();
  const share = (loan, kind) => run(async () => { await sharing.share(loan, kind, book.title); reload(); });
  const available = Boolean(entry) && library.readingActions && !library.readOnly && loans.ready;
  const open = orderLoans(loans.open);
  const items = !available || open.length > 0 ? [] : [
    ...(entry.is_owned ? [{ id: "lend", label: "Lend this book", onSelect: () => setSheet({ mode: "lent" }) }] : []),
    { id: "borrowed", label: "I borrowed this", onSelect: () => setSheet({ mode: "borrowed" }) },
  ];
  const node = available && (open.length > 0 || loans.past.length > 0 || error) ? <section className="bvr-section" aria-label="Lending">
    {open.length > 0 && <ListRows>{open.map(loan => {
      const lent = loan.direction === "lent", back = lent && loan.said_back, overdue = loan.overdue && !back;
      return <ListRow key={loan.id} full title={<>{back ? `${loan.person_name} says it’s back` : who(loan)}{overdue && <> <span className="bvr-chip">Overdue</span></>}</>}
        detail={<span className="bvr-loan"><span>{sinceLine(loan)}</span>
          <span className="bvr-loan-actions">
            <Button size="compact" kind="secondary" disabled={busy} onClick={() => run(async () => { await updateLoan(loan.id, { ended: true }); reload(); })}>{lent ? "Returned" : "Given back"}</Button>
            {lent && !back && <Button size="compact" kind="text" disabled={busy} onClick={() => share(loan, overdue ? "remind" : "send")}>{overdue ? `Remind ${loan.person_name}` : `Send ${loan.person_name} a link`}</Button>}
            {lent && loan.has_link && !back && <Button size="compact" kind="text" disabled={busy} onClick={() => run(async () => { await revokeLoanShare(loan.id); reload(); })}>Stop sharing</Button>}
          </span></span>}
        action={<Menu clear label={`Options for ${who(loan)}`} title="Loan" items={[{ id: "edit", label: "Edit", onSelect: () => setSheet({ mode: loan.direction, loan }) }, { id: "delete", label: "Delete", danger: true, onSelect: () => setConfirming(loan) }]} />} />;
    })}</ListRows>}
    {error && <p role="alert" className="bvr-error">{error}</p>}
    {loans.past.length > 0 && <><p className="bvr-sub">Past loans</p><ListRows>{loans.past.map(loan => <ListRow key={loan.id} full title={<span className="bvr-note-text">{pastLine(loan)}</span>} />)}</ListRows></>}
  </section> : null;
  const sheets = available && <>
    {sheet && <LoanSheet key={sheet.loan?.id || sheet.mode} mode={sheet.mode} loan={sheet.loan} book={book} entryId={entryId} bookId={bookId} onClose={() => setSheet(null)} onSaved={saved} onShare={share} />}
    {confirming && <Sheet open onClose={() => setConfirming(null)} title="Delete this loan?" primary={{ label: "Delete", danger: true, props: { onClick: () => { const loan = confirming; setConfirming(null); run(async () => { await deleteLoan(loan.id); reload(); }); } } }}>
      <p>This can’t be undone.</p></Sheet>}
    {sharing.sheet}
  </>;
  return { items, node, sheets };
}
