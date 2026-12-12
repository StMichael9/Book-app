import { useState } from "react";
import { createPost, createReply, editPost, reportPost } from "../../api/clubs.js";
import { ChipChoiceGroup, Sheet, TextField } from "../blocks/index.js";
import { useClubName } from "./ClubNameSheet.jsx";
import { codeOf, positionLabel } from "./clubFormat.js";
import { CANCEL, EDIT_POST, NO_SPOILERS, REPLY, replyTo as replyToLabel, POST, POST_PLACEHOLDER, REACHED_A_PAGE, REPORT, REPORT_PRIVACY, REPORT_THIS_POST, SAVE, SPOILERS_HELP, SPOILERS_UP_TO_PAGE, WHY_OPTIONAL, WRITE_A_POST, YOUR_POST, reachedAPageAt, spoilersFixed } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// Write a post, or (with `replyTo`) a reply. A post is "No spoilers" or "Spoilers up to page": the page field shows only for the second and starts at your own
// page, and members who haven't read that far see the post locked. The server reads page 0 as no anchor; an empty page lets it use your own page. A reply has
// no spoiler choice: it takes its post's part.
export function WritePostSheet({ clubId, book, myPage, replyTo = null, onClose, onPosted }) {
  const [text, setText] = useState(""), [page, setPage] = useState(myPage != null ? String(myPage) : ""), [free, setFree] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState(""), { withName, sheet: nameSheet } = useClubName();
  async function submit(event) {
    event.preventDefault();
    const body = text.trim(), value = Number(page);
    if (!body || pending) return;
    const anchor = free ? { anchor_unit: "pages", anchor_value: 0 } : Number.isInteger(value) && value > 0 ? { anchor_unit: "pages", anchor_value: value } : {};
    setPending(true); setError("");
    try { if (!await withName(POST, async () => onPosted(replyTo ? await createReply(clubId, replyTo.id, body) : await createPost(clubId, book.id, { body, ...anchor })), { saveFirst: true })) setPending(false); }
    catch (failure) { setError(codeOf(failure) === "anchor_ahead_of_progress" ? (myPage != null ? reachedAPageAt(myPage) : REACHED_A_PAGE) : "Your post couldn’t be saved. Please try again."); setPending(false); }
  }
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={replyTo ? REPLY : WRITE_A_POST} primary={{ label: POST, busy: pending, props: { type: "submit", form: "bv-club-post-form", disabled: !text.trim() } }}>
    <form id="bv-club-post-form" onSubmit={submit} noValidate aria-busy={pending} className="bvb-sheet-form">
      <TextField label={replyTo ? replyToLabel(replyTo.name) : YOUR_POST} id="bv-club-post-text" multiline rows={4} maxLength={2000} placeholder={replyTo ? undefined : POST_PLACEHOLDER} value={text} onChange={event => { setText(event.target.value); setError(""); }} />
      {!replyTo && <ChipChoiceGroup label={WRITE_A_POST} name="post-spoilers" value={free ? "none" : "page"} onChange={value => { setFree(value === "none"); setError(""); }}
        options={[{ value: "none", label: NO_SPOILERS }, { value: "page", label: SPOILERS_UP_TO_PAGE }]} />}
      {!replyTo && !free && <TextField label={SPOILERS_UP_TO_PAGE} labelHidden id="bv-club-post-page" helper={SPOILERS_HELP} inputMode="numeric" autoComplete="off" aria-invalid={error ? "true" : undefined} value={page} onChange={event => { setPage(event.target.value.replace(/\D/g, "").slice(0, 6)); setError(""); }} />}
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </form>
    {nameSheet}
  </Sheet>;
}

// Edit post: the text only. The spoiler page stays as it was, shown as a fixed line.
export function EditPostSheet({ clubId, post, onClose, onSaved }) {
  const [text, setText] = useState(post.body), [pending, setPending] = useState(false), [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    const body = text.trim();
    if (!body || pending) return;
    setPending(true); setError("");
    try { await editPost(clubId, post.id, body); onSaved(); } catch { setError(SAVE_FAILED); setPending(false); }
  }
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={EDIT_POST} cancelLabel={CANCEL} primary={{ label: SAVE, busy: pending, props: { type: "submit", form: "bv-club-edit-form", disabled: !text.trim() } }}>
    <form id="bv-club-edit-form" onSubmit={submit} noValidate aria-busy={pending} className="bvb-sheet-form">
      <TextField label={YOUR_POST} id="bv-club-edit-text" multiline rows={4} maxLength={2000} value={text} onChange={event => { setText(event.target.value); setError(""); }} />
      {post.anchor && <p className="bvb-shape-sub">{spoilersFixed(positionLabel(post.anchor.unit, post.anchor.value))}</p>}
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </form>
  </Sheet>;
}

// Report this post: who sees reports, and an optional reason.
export function ReportSheet({ clubId, post, onClose, onReported }) {
  const [reason, setReason] = useState(""), [pending, setPending] = useState(false), [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true); setError("");
    try { await reportPost(clubId, post.id, reason.trim()); onReported(); } catch { setError(SAVE_FAILED); setPending(false); }
  }
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={REPORT_THIS_POST} cancelLabel={CANCEL} primary={{ label: REPORT, busy: pending, props: { type: "submit", form: "bv-club-report-form" } }}>
    <form id="bv-club-report-form" onSubmit={submit} noValidate aria-busy={pending} className="bvb-sheet-form">
      <p className="bvb-sheet-text">{REPORT_PRIVACY}</p>
      <TextField label={WHY_OPTIONAL} id="bv-club-report-why" maxLength={200} autoComplete="off" value={reason} onChange={event => setReason(event.target.value)} />
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </form>
  </Sheet>;
}
