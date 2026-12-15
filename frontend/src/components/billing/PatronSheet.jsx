import { useState } from "react";
import { Sheet } from "../blocks/index.js";
import { BuyFoot, IntervalChips, Price, UsCheck, useOffer } from "./BuyFlow.jsx";
import { BECOME_PATRON, CANCEL, PATRON_PERKS, SOMETHING_WRONG, US_TITLE, foundingPatron, money } from "./billingCopy.js";

// Become a Patron (Settings; approved by Michael, 15 Dec): three perks, the founding price while places last, then the same buy rules as
// every other plan.
export default function PatronSheet({ onClose }) {
  const [interval, setInterval] = useState("month"), [step, setStep] = useState("plan");
  const offer = useOffer("patron", interval, null);
  const data = offer.data;
  return <Sheet open onClose={onClose} title={step === "us" ? US_TITLE : BECOME_PATRON} bare>
    <div className="bvb-bill-sheet">
      {step === "us" ? <UsCheck renewal={data?.renewal_line} product="patron" interval={interval} onCancel={onClose} /> : <>
        <ul className="bvb-bill-perks">{PATRON_PERKS.map(item => <li key={item}>{item}</li>)}</ul>
        {data?.founding && <p className="bvb-bill-founding">{foundingPatron(money(data.cents), data.founding_patrons_left)}</p>}
        <IntervalChips prices={data?.prices?.patron} value={interval} onChange={setInterval} />
        <Price cents={data?.cents} interval={interval} />
        <BuyFoot renewal={data?.renewal_line} primaryLabel={BECOME_PATRON} disabled={!data} error={offer.error ? SOMETHING_WRONG : ""}
          onPrimary={() => setStep("us")} cancelLabel={CANCEL} onCancel={onClose} />
      </>}
    </div>
  </Sheet>;
}
