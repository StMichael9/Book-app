import { useState } from "react";
import { Sheet } from "../blocks/index.js";
import { switchClubPlan } from "../../api/billing.js";
import { BuyFoot, IntervalChips, Price, StatusRow, UsCheck, goToPortal, useOffer } from "./BuyFlow.jsx";
import { ADD_A_CARD, CANCEL, CLOSE, CLUB_PLAN, LARGE_PERKS, PLAN_NAMES, PLUS_PERKS, SOMETHING_WRONG, SWITCH_TO_LARGE, TO_CANCEL, TRIAL_ROW, TRY_FREE, US_TITLE,
  money, noCardBack, onFree, planDetail, shortDate } from "./billingCopy.js";

// The club's plan (owner only, from the club ⋯ menu, "Try Club Plus free", "See Club Large" and "Upgrade to turn back on"). Approved by
// Michael, 15 Dec: Free offers Club Plus with its 30-day trial; a trial offers "Add a card"; Club Plus offers Club Large. Cancelling lives in
// Settings, Billing. One primary per view.

const Perks = ({ items }) => <ul className="bvb-bill-perks">{items.map(item => <li key={item}>{item}</li>)}</ul>;

function members(club) {
  return club.plan_cap ? `${club.member_count} of ${club.plan_cap} members` : `${club.member_count} members`;
}

// Free: Club Plus, with the trial when the club has never had a plan.
function FreeView({ club, step, setStep, onClose }) {
  const [interval, setInterval] = useState("month");
  const offer = useOffer("club_plus", interval, club.id);
  const data = offer.data;
  if (step === "us") return <UsCheck renewal={data?.renewal_line} product="club_plus" interval={interval} clubId={club.id} onCancel={onClose} />;
  return <>
    <p className="bvb-shape-sub">{onFree(club.name)}</p>
    <h3 className="bvb-bill-sec">{PLAN_NAMES.club_plus}</h3>
    <Perks items={PLUS_PERKS} />
    <IntervalChips prices={data?.prices?.club_plus} value={interval} onChange={setInterval} />
    <Price cents={data?.prices?.club_plus?.[interval]} interval={interval} />
    <BuyFoot renewal={data?.renewal_line} primaryLabel={data && !data.trial_days ? `${PLAN_NAMES.club_plus} · ${money(data.cents)}` : TRY_FREE}
      disabled={!data} error={offer.error ? SOMETHING_WRONG : ""} onPrimary={() => setStep("us")} cancelLabel={CANCEL} onCancel={onClose} />
  </>;
}

// A trial: when it ends, what happens without a card, and "Add a card" (the portal's card form; a changed period is switched first).
function TrialView({ club, plan, onClose }) {
  const [interval, setInterval] = useState(plan.interval || "month"), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const offer = useOffer("club_plus", interval, club.id);
  const data = offer.data, ends = shortDate(plan.current_period_end);
  async function addCard() {
    setBusy(true); setError("");
    try {
      if (interval !== plan.interval) await switchClubPlan(club.id, "club_plus", interval);
      await goToPortal({ update_card: true });
    } catch { setError(SOMETHING_WRONG); setBusy(false); }
  }
  return <>
    <StatusRow title={TRIAL_ROW} detail={`Ends ${ends} · ${members(club)}`} />
    <p className="bvb-bill-note">{noCardBack(ends)}</p>
    <IntervalChips prices={data?.prices?.club_plus} value={interval} onChange={setInterval} />
    <Price cents={data?.prices?.club_plus?.[interval]} interval={interval} />
    <BuyFoot renewal={data?.renewal_line} primaryLabel={ADD_A_CARD} busy={busy} disabled={!data} error={error}
      onPrimary={addCard} cancelLabel={CLOSE} onCancel={onClose} />
  </>;
}

// Club Plus: its status, then Club Large (no member limit) as the one offer. The switch keeps the same subscription.
function PlusView({ club, plan, onClose, onChanged }) {
  const [interval, setInterval] = useState(plan.interval || "month"), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const offer = useOffer("club_large", interval, club.id);
  const data = offer.data, detail = planDetail({ ...plan, kind: "club_plus" });
  async function switchPlan() {
    setBusy(true); setError("");
    try { await switchClubPlan(club.id, "club_large", interval); onChanged(); onClose(); }
    catch { setError(SOMETHING_WRONG); setBusy(false); }
  }
  return <>
    <StatusRow title={PLAN_NAMES.club_plus} detail={`${detail.text} · ${members(club)}`} failed={detail.failed} />
    <h3 className="bvb-bill-sec">{PLAN_NAMES.club_large}</h3>
    <Perks items={LARGE_PERKS} />
    <IntervalChips prices={data?.prices?.club_large} value={interval} onChange={setInterval} />
    <Price cents={data?.prices?.club_large?.[interval]} interval={interval} />
    <p className="bvb-shape-sub">{TO_CANCEL}</p>
    <BuyFoot renewal={data?.renewal_line} primaryLabel={SWITCH_TO_LARGE} busy={busy} disabled={!data} error={error}
      onPrimary={switchPlan} cancelLabel={CLOSE} onCancel={onClose} />
  </>;
}

// Club Large: its status only; cancelling is in Settings, Billing.
function LargeView({ club, plan }) {
  const detail = planDetail({ ...plan, kind: "club_large" });
  return <>
    <StatusRow title={PLAN_NAMES.club_large} detail={`${detail.text} · ${members(club)}`} failed={detail.failed} />
    <p className="bvb-shape-sub">{TO_CANCEL}</p>
  </>;
}

export default function ClubPlanSheet({ club, onClose, onChanged }) {
  const plan = club.billing?.plan, [step, setStep] = useState("plan");
  const view = !plan ? "free" : plan.status === "trialing" ? "trial" : plan.kind === "club_large" ? "large" : "plus";
  return <Sheet open onClose={onClose} title={step === "us" ? US_TITLE : CLUB_PLAN} bare={view !== "large"} cancelLabel={CLOSE}>
    <div className="bvb-bill-sheet">
      {view === "free" && <FreeView club={club} step={step} setStep={setStep} onClose={onClose} />}
      {view === "trial" && <TrialView club={club} plan={plan} onClose={onClose} />}
      {view === "plus" && <PlusView club={club} plan={plan} onClose={onClose} onChanged={onChanged} />}
      {view === "large" && <LargeView club={club} plan={plan} />}
    </div>
  </Sheet>;
}
