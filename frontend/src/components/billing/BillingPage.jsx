import { useState } from "react";
import { Navigate } from "react-router-dom";
import { Button, ListRow, ListRows } from "../blocks/index.js";
import { PageHeading } from "../ui-v2/primitives.jsx";
import { useRequest } from "../ui-v2/data.js";
import { getBilling, resumePlan } from "../../api/billing.js";
import { goToPortal } from "./BuyFlow.jsx";
import { BILLING, CANCEL_PLAN, MANAGE_BILLING, MANAGE_HELP, NO_PLANS, QUESTIONS, RENEW_PLAN, SECURE, SOMETHING_WRONG, planDetail, planTitle } from "./billingCopy.js";
import "../../styles/ui-v2/billing.css";

// Settings, Billing (approved by Michael, 15 Dec): one row per plan with one text button: "Cancel plan" (Stripe's portal, straight at
// cancelling: launch rules D7, no save offer) or "Renew plan" for a plan set to cancel. Then Manage billing (the whole portal: a failed
// payment's card is updated there). Admin-only until go-live: anyone else is sent back to Settings.
function PlanRow({ item, onChanged }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const detail = planDetail(item);
  async function act(work) {
    setBusy(true); setError("");
    try { await work(); } catch { setError(SOMETHING_WRONG); setBusy(false); }
  }
  const action = item.cancel_at_period_end
      ? <Button kind="text" size="compact" busy={busy} onClick={() => act(async () => { await resumePlan(item.id); onChanged(); setBusy(false); })}>{RENEW_PLAN}</Button>
      : <Button kind="text" size="compact" busy={busy} onClick={() => act(() => goToPortal({ cancel: item.id }))}>{CANCEL_PLAN}</Button>;
  return <ListRow title={planTitle(item)} detail={detail.failed ? <span className="bvb-bill-failed">{detail.text}</span> : detail.text} action={action}
    after={error ? <p className="bvb-field-error" role="alert">{error}</p> : null} />;
}

export default function BillingPage() {
  const billing = useRequest(getBilling, "me-billing");
  const [portalBusy, setPortalBusy] = useState(false), [error, setError] = useState("");
  if (billing.data && !billing.data.can_buy) return <Navigate replace to="/settings" />;
  const plans = (billing.data?.entitlements || []).filter(item => item.active || item.status === "past_due");
  async function manage() {
    setPortalBusy(true); setError("");
    try { await goToPortal({}); } catch { setError(SOMETHING_WRONG); setPortalBusy(false); }
  }
  return <section className="bv-container"><div className="bv-settings bvb-billing"><PageHeading title={BILLING} />
    {billing.error && <p className="bvb-field-error" role="alert">{SOMETHING_WRONG}</p>}
    {billing.data && (plans.length
      ? <ListRows aria-label={BILLING}>{plans.map(item => <PlanRow key={item.id} item={item} onChanged={billing.retry} />)}</ListRows>
      : <p className="bvb-shape-sub">{NO_PLANS}</p>)}
    {billing.data && plans.length > 0 && <div className="bvb-billing-manage">
      <Button kind="secondary" busy={portalBusy} onClick={manage}>{MANAGE_BILLING}</Button>
      <p className="bvb-shape-sub">{MANAGE_HELP}</p>
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </div>}
    <p className="bvb-bill-legal">{SECURE} {QUESTIONS}</p>
  </div></section>;
}
