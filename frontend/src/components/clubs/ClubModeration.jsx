import { useState } from "react";
import { removeMember, reviewPost, setMemberRole, transferClub } from "../../api/clubs.js";
import { Button, ListRow, ListRows, Sheet } from "../blocks/index.js";
import { ConfirmSheet } from "./ClubSheets.jsx";
import { progressText, shortDate } from "./clubFormat.js";
import { CANCEL, KEEP_IT, MAKE_ADMIN, MAKE_MEMBER, MAKE_OWNER, MAKE_OWNER_TEXT, NOTHING_TO_REVIEW, REMOVE, REMOVE_FROM_CLUB, REMOVE_IT, REMOVE_MEMBER_TEXT, REPORTED_HELP, REPORTED_POSTS, ROLE_ADMIN, ROLE_MEMBER, joined, makeOwnerTitle, removeMemberTitle, reportedTimes } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// Reported posts: each with who wrote it, how many times it was reported, its text and the reasons given, and the two answers: Keep it or Remove it.
export function ReportedSheet({ clubId, items, onClose, onChanged }) {
  const [busy, setBusy] = useState(0), [error, setError] = useState("");
  async function review(post, action) {
    if (busy) return;
    setBusy(post.id); setError("");
    try { await reviewPost(clubId, post.id, action); onChanged(); } catch { setError(SAVE_FAILED); }
    setBusy(0);
  }
  return <Sheet open onClose={onClose} title={REPORTED_POSTS} width="list">
    {items.length === 0 ? <p className="bvb-sheet-text">{NOTHING_TO_REVIEW}</p> : <div className="bvb-sheet-form">
      <ListRows>{items.map(post => <ListRow key={post.id} full title={<>{post.author} <span className="bvb-shape-meta">{reportedTimes(post.report_count)}</span></>}
        detail={<><span className="bvb-line">{post.body}</span>{(post.reasons || []).map((reason, index) => <span key={index} className="bvb-line">“{reason}”</span>)}</>}
        action={<span className="bvb-stack"><Button kind="secondary" size="compact" disabled={busy === post.id} onClick={() => review(post, "restore")}>{KEEP_IT}</Button><Button kind="secondary" size="compact" tone="danger" disabled={busy === post.id} onClick={() => review(post, "delete")}>{REMOVE_IT}</Button></span>} />)}</ListRows>
      <p className="bvb-shape-sub">{REPORTED_HELP}</p></div>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
  </Sheet>;
}

// A member's options for owners and admins: who they are and how far they are, then Make admin / Make member (owners only) and Remove from club (which asks first).
export function MemberSheet({ club, member, pageCount, owner, onClose, onChanged }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [confirming, setConfirming] = useState(false), [handing, setHanding] = useState(false);
  async function act(work) {
    if (busy) return false;
    setBusy(true); setError("");
    try { await work(); setBusy(false); return true; } catch { setError(SAVE_FAILED); setBusy(false); return false; }
  }
  const role = to => async () => { if (await act(() => setMemberRole(club.id, member.user_id, to))) { onChanged(); onClose(); } };
  return <>
    <Sheet open={!confirming && !handing} onClose={onClose} title={member.name}>
      <div className="bvb-sheet-form">
        <p className="bvb-sheet-text">{[member.role === "admin" ? ROLE_ADMIN : ROLE_MEMBER, progressText(member, pageCount)].filter(Boolean).join(" · ")}</p>
        {member.joined_at && <p className="bvb-sheet-text">{joined(shortDate(member.joined_at.slice(0, 10)))}</p>}
        <div className="bvb-stack bvb-stack--col">
          {owner && member.role === "member" && <Button kind="secondary" busy={busy} onClick={role("admin")}>{MAKE_ADMIN}</Button>}
          {owner && member.role === "admin" && <Button kind="secondary" busy={busy} onClick={role("member")}>{MAKE_MEMBER}</Button>}
          {owner && <Button kind="secondary" busy={busy} onClick={() => setHanding(true)}>{MAKE_OWNER}</Button>}
          <Button kind="text" tone="danger" busy={busy} onClick={() => setConfirming(true)}>{REMOVE_FROM_CLUB}</Button>
        </div>
        {error && <p className="bvb-field-error" role="alert">{error}</p>}
      </div>
    </Sheet>
    {handing && <ConfirmSheet title={makeOwnerTitle(member.name)} text={MAKE_OWNER_TEXT} confirmLabel={MAKE_OWNER} cancelLabel={CANCEL} pending={busy} error={error} onClose={() => { setHanding(false); setError(""); }}
      onConfirm={async () => { if (await act(() => transferClub(club.id, member.user_id))) { onChanged(); onClose(); } }} />}
    {confirming && <ConfirmSheet title={removeMemberTitle(member.name)} text={REMOVE_MEMBER_TEXT} confirmLabel={REMOVE} cancelLabel={CANCEL} danger pending={busy} error={error} onClose={() => setConfirming(false)}
      onConfirm={async () => { if (await act(() => removeMember(club.id, member.user_id))) { onChanged(); onClose(); } }} />}
  </>;
}
