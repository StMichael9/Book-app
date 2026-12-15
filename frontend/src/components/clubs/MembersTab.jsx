import { useState } from "react";
import { Avatar, Button, ListRow, ListRows, Sheet } from "../blocks/index.js";
import { MemberSheet } from "./ClubModeration.jsx";
import { ClubSizeSheet } from "./ClubSheets.jsx";
import { pageOf, progressText } from "./clubFormat.js";
import { colourFor } from "./clubPeople.js";
import { ADD_PLACES, CHANGE, INVITE_PEOPLE, CLUB_FULL, SHARE_HELP, SHARE_MY_PROGRESS, SHARING_OFF, SHARING_ON, YOU, placesUsed, roleLabel, rsvpWord, seeAll } from "./clubCopy.js";
import { MOST_PLUS_ALLOWS, PAUSED_LINE, PLUS_ALLOWS_100, SEE_LARGE, TRY_PLUS_FREE, UPGRADE_TO_RESUME } from "../billing/billingCopy.js";

const BIG = 12, SHOWN = 5;

// What this reader may do to this member (the rules the server enforces): owners change roles and remove anyone but themselves; admins remove members.
const canAct = (member, mod, owner) => mod && !member.me && member.role !== "owner" && (owner || member.role === "member");

// Members nearest your page first (you first of all); those who don't share their page come last.
function nearest(list, pageCount) {
  const me = list.find(member => member.me), mine = me ? pageOf(me.progress, pageCount) : null;
  const distance = member => { const page = member.shares_progress || member.me ? pageOf(member.progress, pageCount) : null; return page == null ? Infinity : mine == null ? 0 : Math.abs(page - mine); };
  return [...list].sort((a, b) => (b.me ? 1 : 0) - (a.me ? 1 : 0) || distance(a) - distance(b));
}
const byPage = (list, pageCount) => [...list].sort((a, b) => (pageOf(a.shares_progress || a.me ? a.progress : null, pageCount) ?? Infinity) - (pageOf(b.shares_progress || b.me ? b.progress : null, pageCount) ?? Infinity));

// The members as rows. Up to 12 are all shown; past that, the 5 nearest your page and "See all {n}", which opens a sheet with everyone, sorted by page. Tap a
// member (owners and admins) for their options.
export function MemberList({ club, list, pageCount, mod, owner, onChanged }) {
  const [open, setOpen] = useState(null), [all, setAll] = useState(false);
  const big = Math.max(club.member_count || 0, list.length) > BIG, ordered = nearest(list, pageCount), shown = big ? ordered.slice(0, SHOWN) : ordered;
  const row = member => {
    const name = member.me ? YOU : member.name;
    const detail = [roleLabel(member), member.rsvp ? rsvpWord(member.rsvp) : "", progressText(member, pageCount)].filter(Boolean).join(" · ");
    const lead = <Avatar name={name} colour={colourFor(member.name)} size="m" />;
    return canAct(member, mod, owner) ? <ListRow key={member.user_id} lead={lead} title={name} detail={detail} chevron onClick={() => setOpen(member)} /> : <ListRow key={member.user_id} lead={lead} title={name} detail={detail} action={<span />} />;
  };
  return <>
    <ListRows>{shown.map(row)}</ListRows>
    {big && <div><Button kind="secondary" onClick={() => setAll(true)}>{seeAll(Math.max(club.member_count || 0, list.length))}</Button></div>}
    {all && <Sheet open width="list" onClose={() => setAll(false)} title="Members"><ListRows>{byPage(list, pageCount).map(row)}</ListRows></Sheet>}
    {open && <MemberSheet club={club} member={open} pageCount={pageCount} owner={owner} onClose={() => setOpen(null)} onChanged={onChanged} />}
  </>;
}

// Members: the switch for sharing your progress, then everyone's place as text; the places count for owners and admins. Invite people and Leave club live in the
// ⋯ menu in the bar.
export default function MembersTab({ club, list, pageCount, mod, owner, sharing, onToggleSharing, onChanged, onInvite, onPlan = null }) {
  const [sizing, setSizing] = useState(false), [note, setNote] = useState("");
  const me = list.find(member => member.me);
  const choices = club.size_choices || [], top = choices.length ? choices[choices.length - 1] : null;
  const limited = club.effective_cap != null, adjustable = choices.length > 1, cap = club.effective_cap, full = limited && club.member_count >= cap;
  const canGrow = adjustable && club.member_limit != null && (top == null || club.member_limit < top);
  // The plan screens (approved 15 Dec): a full free club is offered Club Plus; a Club Plus club at 100, Club Large. Only for readers who can buy.
  const upsell = !onPlan ? null : club.plan === "free" ? { line: PLUS_ALLOWS_100, button: TRY_PLUS_FREE }
    : club.plan === "plus" && cap === club.plan_cap ? { line: MOST_PLUS_ALLOWS, button: SEE_LARGE } : null;
  async function toggle(value) {
    setNote("");
    const ok = await onToggleSharing(value);
    setNote(ok ? (value ? SHARING_ON : SHARING_OFF) : "That couldn’t be saved. Please try again.");
  }
  return <section aria-label="Members" className="bvb-tabgap">
    {mod && onInvite && <div><Button kind="secondary" onClick={onInvite}>{INVITE_PEOPLE}</Button></div>}
    {owner && limited && full && <div><p className="bvb-shape-sub"><b>{CLUB_FULL}</b>{!canGrow && upsell && ` ${upsell.line}`}</p>
      {canGrow ? <Button kind="secondary" onClick={() => setSizing(true)}>{ADD_PLACES}</Button> : upsell && <Button kind="secondary" onClick={onPlan}>{upsell.button}</Button>}</div>}
    {owner && onPlan && list.some(member => member.role_paused) && <div><p className="bvb-shape-sub">{PAUSED_LINE}</p><Button kind="secondary" onClick={onPlan}>{UPGRADE_TO_RESUME}</Button></div>}
    {mod && limited && <p className="bvb-shape-sub">{placesUsed(club.member_count, cap)}{owner && adjustable && <> <Button kind="text" size="compact" onClick={() => setSizing(true)}>{CHANGE}</Button></>}</p>}
    {me && <ListRows><ListRow title={SHARE_MY_PROGRESS} detail={SHARE_HELP} toggle={{ checked: sharing, onChange: toggle }} /></ListRows>}
    <MemberList club={club} list={list} pageCount={pageCount} mod={mod} owner={owner} onChanged={onChanged} />
    <p className="bvb-shape-sub" role="status">{note}</p>
    {sizing && <ClubSizeSheet club={club} onClose={() => setSizing(false)} onSaved={() => { setSizing(false); onChanged(); }} />}
  </section>;
}
