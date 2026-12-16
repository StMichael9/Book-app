import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Button, ChipChoiceGroup, ListRow, ListRows, Sheet } from "../blocks/index.js";
import { getOffer, openPortal, startCheckout } from "../../api/billing.js";
import { MONTHLY, NO, NOT_IN_US, NO_REFUNDS, PAYMENT_FAILED, QUESTIONS, SECURE, SOMETHING_WRONG, US_TEXT, YES_CONTINUE, money, priceLine, yearlySave } from "./billingCopy.js";
import "../../styles/ui-v2/billing.css";

// The shared pieces of every buy flow (Michael approved, 15 Dec): the renewal line directly above the primary, the refund and Stripe lines
// directly under it, and "Are you in the US?" in the same sheet before Stripe's Checkout opens. The renewal line is the server's, so the app
// and Stripe always say the same thing.

export function useOffer(product, interval, clubId) {
  const [state, setState] = useState({ key: null, data: null, error: false });
  const key = `${product}:${interval}:${clubId || ""}`;
  useEffect(() => {
    let live = true;
    getOffer({ product, interval, clubId }).then(data => { if (live) setState({ key, data, error: false }); },
      () => { if (live) setState({ key, data: null, error: true }); });
    return () => { live = false; };
  }, [key, product, interval, clubId]);
  return state.key === key ? state : { key, data: null, error: false };
}

export const redirectTo = url => { window.location.assign(url); };

// Monthly / Yearly · save $X: the saving is worked out from the two prices the server returns.
export function IntervalChips({ prices, value, onChange }) {
  if (!prices?.month || !prices?.year) return null;
  return <ChipChoiceGroup label="Billing period" name="interval" value={value} onChange={onChange}
    options={[{ value: "month", label: MONTHLY }, { value: "year", label: yearlySave(prices.month * 12 - prices.year) }]} />;
}

export function Price({ cents, interval }) {
  return cents != null ? <p className="bvb-bill-price">{money(cents)} <small>{priceLine(interval)}</small></p> : null;
}

export function LegalLines() {
  return <div className="bvb-bill-legal"><p>{NO_REFUNDS}</p><p>{SECURE} {QUESTIONS}</p></div>;
}

// The foot of a buy sheet: renewal line, the one primary, the legal lines, then Cancel or Close as the text button.
export function BuyFoot({ renewal, primaryLabel, busy = false, disabled = false, onPrimary, cancelLabel, onCancel, error }) {
  return <div className="bvb-bill-foot">
    {renewal && <p className="bvb-bill-renew">{renewal}</p>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
    <Button kind="primary" full busy={busy} disabled={disabled} onClick={onPrimary}>{primaryLabel}</Button>
    <LegalLines />
    <Button kind="text" disabled={busy} onClick={onCancel}>{cancelLabel}</Button>
  </div>;
}

// "Are you in the US?": Yes opens Stripe's Checkout; No says plans aren't available and buys nothing.
export function UsCheck({ renewal, product, interval, clubId, onCancel }) {
  const [busy, setBusy] = useState(false), [refused, setRefused] = useState(false), [error, setError] = useState("");
  async function yes() {
    setBusy(true); setError("");
    try { const { url } = await startCheckout({ product, interval, clubId }); redirectTo(url); }
    catch { setError(SOMETHING_WRONG); setBusy(false); }
  }
  return <>
    <p>{US_TEXT}</p>
    {refused && <p className="bvb-bill-note" role="status">{NOT_IN_US}</p>}
    <div className="bvb-bill-foot">
      {renewal && <p className="bvb-bill-renew">{renewal}</p>}
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
      <Button kind="primary" full busy={busy} disabled={refused} onClick={yes}>{YES_CONTINUE}</Button>
      <Button kind="text" disabled={busy} onClick={() => (refused ? onCancel() : setRefused(true))}>{NO}</Button>
      <LegalLines />
    </div>
  </>;
}

// Stripe's portal: straight at cancelling one plan, at the card form, or the whole portal.
export async function goToPortal(options) {
  const { url } = await openPortal(options);
  redirectTo(url);
}

// A plan's detail line: only "Payment failed" is in the danger colour, the rest stays muted (approved mock).
export function DetailText({ detail }) {
  return detail.failed ? <><span className="bvb-bill-failed">{PAYMENT_FAILED}</span> · {detail.text}</> : detail.text;
}

export function StatusRow({ title, detail }) {
  return <ListRows><ListRow title={title} detail={<DetailText detail={detail} />} /></ListRows>;
}

// A perk list with the green check, as in the mock.
export function Perks({ items }) {
  return <ul className="bvb-bill-perks">{items.map(item => <li key={item}><Check aria-hidden="true" />{item}</li>)}</ul>;
}

export { Sheet };
