import { useState } from "react";
import { Avatar, Button, ListRow, ListRows, Sheet } from "../blocks/index.js";
import { MemberSheet } from "./ClubModeration.jsx";
import { ClubSizeSheet } from "./ClubSheets.jsx";
import { pageOf, progressText } from "./clubFormat.js";
import { colourFor } from "./clubPeople.js";
import { ADD_PLACES, CHANGE, INVITE_PEOPLE, CLUB_FULL, CLUB_FULL_TEXT, SIZE_MAX, SHARE_HELP, SHARE_MY_PROGRESS, SHARING_OFF, SHARING_ON, YOU, placesUsed, rsvpWord, seeAll } from "./clubCopy.js";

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
    const detail = [member.role !== "member" ? member.role : "", member.rsvp ? rsvpWord(member.rsvp) : "", progressText(member, pageCount)].filter(Boolean).join(" · ");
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
export default function MembersTab({ club, list, pageCount, mod, owner, sharing, onToggleSharing, onChanged, onInvite }) {
  const [sizing, setSizing] = useState(false), [note, setNote] = useState("");
  const me = list.find(member => member.me);
  const limited = !club.club_plus && club.effective_cap !== null, adjustable = club.member_limit != null, cap = club.effective_cap ?? club.cap.free_limit, full = club.effective_cap != null ? club.member_count >= club.effective_cap : club.cap.full;
  async function toggle(value) {
    setNote("");
    const ok = await onToggleSharing(value);
    setNote(ok ? (value ? SHARING_ON : SHARING_OFF) : "That couldn’t be saved. Please try again.");
  }
  return <section aria-label="Members" className="bvb-tabgap">
    {mod && onInvite && <div><Button kind="secondary" onClick={onInvite}>{INVITE_PEOPLE}</Button></div>}
    {owner && limited && full && <div><p className="bvb-shape-sub"><b>{CLUB_FULL}</b>{!(adjustable && club.member_limit < SIZE_MAX) && ` ${CLUB_FULL_TEXT}`}</p>{adjustable && club.member_limit < SIZE_MAX && <Button kind="secondary" onClick={() => setSizing(true)}>{ADD_PLACES}</Button>}</div>}
    {mod && limited && <p className="bvb-shape-sub">{placesUsed(club.member_count, cap)}{owner && adjustable && <> <Button kind="text" size="compact" onClick={() => setSizing(true)}>{CHANGE}</Button></>}</p>}
    {me && <ListRows><ListRow title={SHARE_MY_PROGRESS} detail={SHARE_HELP} toggle={{ checked: sharing, onChange: toggle }} /></ListRows>}
    <MemberList club={club} list={list} pageCount={pageCount} mod={mod} owner={owner} onChanged={onChanged} />
    <p className="bvb-shape-sub" role="status">{note}</p>
    {sizing && <ClubSizeSheet club={club} onClose={() => setSizing(false)} onSaved={() => { setSizing(false); onChanged(); }} />}
  </section>;
}
