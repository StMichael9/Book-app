import { useState } from "react";
import { Avatar, Button, ListRow, ListRows } from "../blocks/index.js";
import { MemberSheet } from "./ClubModeration.jsx";
import { ClubSizeSheet } from "./ClubSheets.jsx";
import { progressText } from "./clubFormat.js";
import { colourAt } from "./clubPeople.js";
import { ADD_PLACES, CHANGE, CLUB_FULL, CLUB_FULL_TEXT, SIZE_MAX, SHARE_HELP, SHARE_MY_PROGRESS, SHARING_OFF, SHARING_ON, YOU, placesUsed, rsvpWord, seeAll } from "./clubCopy.js";

const SHOWN = 6;

// What this reader may do to this member (the rules the server enforces): owners change roles and remove anyone but themselves; admins remove members.
const canAct = (member, mod, owner) => mod && !member.me && member.role !== "owner" && (owner || member.role === "member");

// Members: your own row first, with the switch for sharing your progress; everyone's place as text; the places count for owners and admins (tap a
// member for their options). Invite people and Leave club live in the ⋯ menu in the bar.
export default function MembersTab({ club, list, pageCount, mod, owner, sharing, onToggleSharing, onChanged }) {
  const [sizing, setSizing] = useState(false), [open, setOpen] = useState(null), [all, setAll] = useState(false), [note, setNote] = useState("");
  const me = list.find(member => member.me), ordered = me ? [me, ...list.filter(member => !member.me)] : list;
  const limited = !club.club_plus && club.effective_cap !== null, adjustable = club.member_limit != null, cap = club.effective_cap ?? club.cap.free_limit, full = club.effective_cap != null ? club.member_count >= club.effective_cap : club.cap.full;
  const shown = all ? ordered : ordered.slice(0, SHOWN);
  async function toggle(value) {
    setNote("");
    const ok = await onToggleSharing(value);
    setNote(ok ? (value ? SHARING_ON : SHARING_OFF) : "That couldn’t be saved. Please try again.");
  }
  return <section aria-label="Members" className="bvb-tabgap">
    {owner && limited && full && <div><p className="bvb-shape-sub"><b>{CLUB_FULL}</b>{!(adjustable && club.member_limit < SIZE_MAX) && ` ${CLUB_FULL_TEXT}`}</p>{adjustable && club.member_limit < SIZE_MAX && <Button kind="secondary" onClick={() => setSizing(true)}>{ADD_PLACES}</Button>}</div>}
    {mod && limited && <p className="bvb-shape-sub">{placesUsed(club.member_count, cap)}{owner && adjustable && <> <Button kind="text" size="compact" onClick={() => setSizing(true)}>{CHANGE}</Button></>}</p>}
    <ListRows>
      {me && <ListRow title={SHARE_MY_PROGRESS} detail={SHARE_HELP} toggle={{ checked: sharing, onChange: toggle }} />}
      {shown.map((member, index) => {
        const name = member.me ? YOU : member.name;
        const detail = [member.role !== "member" ? member.role : "", member.rsvp ? rsvpWord(member.rsvp) : "", progressText(member, pageCount)].filter(Boolean).join(" · ");
        const lead = <Avatar name={name} colour={colourAt(index)} size="m" />;
        return canAct(member, mod, owner) ? <ListRow key={member.user_id} lead={lead} title={name} detail={detail} chevron onClick={() => setOpen(member)} /> : <ListRow key={member.user_id} lead={lead} title={name} detail={detail} action={<span />} />;
      })}
    </ListRows>
    {!all && ordered.length > SHOWN && <div><Button kind="secondary" onClick={() => setAll(true)}>{seeAll(ordered.length)}</Button></div>}
    <p className="bvb-shape-sub" role="status">{note}</p>
    {sizing && <ClubSizeSheet club={club} onClose={() => setSizing(false)} onSaved={() => { setSizing(false); onChanged(); }} />}
    {open && <MemberSheet club={club} member={open} pageCount={pageCount} owner={owner} onClose={() => setOpen(null)} onChanged={onChanged} />}
  </section>;
}
