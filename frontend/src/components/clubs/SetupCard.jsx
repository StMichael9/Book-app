import { Check } from "lucide-react";
import { ListRow, ListRows, RowIcon } from "../blocks/index.js";
import { CHOOSE_A_BOOK, INVITE_PEOPLE, MAKE_A_READING_PLAN, SET_UP_YOUR_CLUB, STEP_CHOOSE_BOOK, STEP_INVITE, STEP_PLAN } from "./clubCopy.js";

// Set up your club (owners and admins): three steps as list rows, each ticked off as the data says it's done (nothing is stored). Only the first step
// still to do can be tapped (a chevron row named for its action).
export default function SetupCard({ club, current, onChooseBook, onMakePlan, onInvite }) {
  const steps = [
    { key: "book", title: STEP_CHOOSE_BOOK, done: Boolean(current), action: CHOOSE_A_BOOK, run: onChooseBook },
    { key: "plan", title: STEP_PLAN, done: Boolean(current && ((current.checkpoints || []).length > 0 || current.ends_on)), action: MAKE_A_READING_PLAN, run: onMakePlan },
    { key: "invite", title: STEP_INVITE, done: club.member_count > 1, action: INVITE_PEOPLE, run: onInvite },
  ];
  const first = steps.find(step => !step.done);
  if (!first) return null;
  return <section className="bvb-club-setup" aria-labelledby="bv-club-setup-h">
    <h2 id="bv-club-setup-h" className="bvb-shape-h3">{SET_UP_YOUR_CLUB}</h2>
    <ListRows>{steps.map(step => step === first || (step.key === "invite" && !step.done) // Invite works before a book is chosen
      ? <ListRow key={step.key} title={step.action} detail={step.title} chevron onClick={step.run} />
      : <ListRow key={step.key} lead={step.done ? <RowIcon icon={Check} /> : undefined} title={step.title} action={<span />} />)}</ListRows>
  </section>;
}
