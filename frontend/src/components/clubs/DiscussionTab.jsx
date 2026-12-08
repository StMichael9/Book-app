import { useRef, useState } from "react";
import { deletePost, getPosts } from "../../api/clubs.js";
import { useRequest } from "../ui-v2/data.js";
import { Avatar, Button, ListRow, ListRows, Menu, RowIcon } from "../blocks/index.js";
import { Lock, Pin } from "lucide-react";
import { ConfirmSheet } from "./ClubSheets.jsx";
import { EditPostSheet, ReportSheet, WritePostSheet } from "./PostSheets.jsx";
import { ago, positionLabel } from "./clubFormat.js";
import { colourAt } from "./clubPeople.js";
import { POST_PLACEHOLDER, PINNED, CANCEL, CANT_UNDO, DELETE_POST, DELETE_POST_TITLE, EDIT_POST, FOR_THE_MEETING, NO_POSTS, NO_SPOILERS_META, OLDER_POSTS, REMOVE_POST, REPORTED, REPORT_POST, UPDATE_MY_PAGE, WRITE_A_POST, YOU, removePostTitle, unlockAt, upTo } from "./clubCopy.js";

// One post, as an avatar row with its full text: who, how far it is up to (or "no spoilers"), when, and its own ⋯ menu: your posts can be edited or
// deleted; other people's reported, and removed too by owners and admins. Room is left under the row for reactions and replies later.
function Post({ post, index, clubId, isMod, pinned = false, onChanged, onReported }) {
  const [sheet, setSheet] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function remove() {
    setBusy(true); setError("");
    try { await deletePost(clubId, post.id); setBusy(false); setSheet(null); onChanged(); } catch { setError("That couldn’t be saved. Please try again."); setBusy(false); }
  }
  const items = post.mine
    ? [{ id: "edit", label: EDIT_POST, onSelect: () => setSheet("edit") }, { id: "delete", label: DELETE_POST, danger: true, onSelect: () => setSheet("delete") }]
    : [{ id: "report", label: REPORT_POST, onSelect: () => setSheet("report") }, ...(isMod ? [{ id: "remove", label: REMOVE_POST, danger: true, onSelect: () => setSheet("remove") }] : [])];
  const name = post.mine ? YOU : post.author.name, when = ago(post.created_at);
  const meta = [post.anchor ? upTo(positionLabel(post.anchor.unit, post.anchor.value)) : NO_SPOILERS_META, when].filter(Boolean).join(" · ");
  const sheets = <>
    {sheet === "edit" && <EditPostSheet clubId={clubId} post={post} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); onChanged(); }} />}
    {sheet === "report" && <ReportSheet clubId={clubId} post={post} onClose={() => setSheet(null)} onReported={() => { setSheet(null); onReported(); }} />}
    {sheet === "delete" && <ConfirmSheet title={DELETE_POST_TITLE} text={CANT_UNDO} confirmLabel={DELETE_POST} cancelLabel={CANCEL} danger pending={busy} error={error} onClose={() => { setSheet(null); setError(""); }} onConfirm={remove} />}
    {sheet === "remove" && <ConfirmSheet title={removePostTitle(post.author.name)} text={CANT_UNDO} confirmLabel={REMOVE_POST} cancelLabel={CANCEL} danger pending={busy} error={error} onClose={() => { setSheet(null); setError(""); }} onConfirm={remove} />}
  </>;
  return <ListRow full lead={<Avatar name={name} colour={colourAt(index)} size="m" />} title={<>{name} <span className="bvb-shape-meta">{meta}</span></>} detail={<>{pinned && <span className="bvb-shape-pin"><Pin aria-hidden="true" />{PINNED}</span>}{post.body}</>}
    action={<Menu clear label={`Options for the post by ${name}`} items={items} />} after={sheets} />;
}

// The lowest point at which the posts further on open.
const lowestUnlock = locked => {
  const pages = locked.filter(post => post.unlocks_at?.unit === "pages").map(post => post.unlocks_at.value), percents = locked.filter(post => post.unlocks_at?.unit === "percent").map(post => post.unlocks_at.value);
  return pages.length ? positionLabel("pages", Math.min(...pages)) : percents.length ? positionLabel("percent", Math.min(...percents)) : "";
};

// Discussion: Write a post (secondary), then the posts on pages you have reached, and the ones further on as a single line with a way to unlock them.
export default function DiscussionTab({ clubId, book, myPage, myName = "", isMod, refreshKey, onChanged, onUpdatePage, questions = [] }) {
  const request = useRequest(() => getPosts(clubId, book.id), `club-posts:${clubId}:${book.id}:${refreshKey}`);
  const [more, setMore] = useState(null), [loadingMore, setLoadingMore] = useState(false), [writing, setWriting] = useState(false), [note, setNote] = useState(""), [error, setError] = useState("");
  const items = [...(request.data?.items || []), ...(more?.items || [])];
  const next = more ? more.next_before : request.data?.next_before;
  // The pinned post (display only) comes first, once; its copy in the feed is skipped. A locked or hidden pin shows nothing extra.
  const pin = request.data?.pinned, pinned = pin && !pin.locked && !pin.hidden && pin.body ? pin : null;
  const posts = items.filter(post => !post.locked && !post.hidden && post.id !== pinned?.id), locked = items.filter(post => post.locked);
  async function showOlder() {
    setLoadingMore(true);
    try { const older = await getPosts(clubId, book.id, next); setMore(current => ({ items: [...(current?.items || []), ...older.items], next_before: older.next_before })); } catch { setError("More posts couldn’t load. Try again."); }
    setLoadingMore(false);
  }
  const refresh = () => { setMore(null); onChanged(); };
  const compose = useRef(null);
  const closeWriter = () => { setWriting(false); requestAnimationFrame(() => compose.current?.focus()); };
  return <section aria-label="Discussion" className="bvb-tabgap">
    <div><div className="bv-club-compose"><Avatar name={myName || YOU} colour={colourAt(0)} size="m" />
      <button ref={compose} type="button" className="bv-club-compose-field" aria-label={WRITE_A_POST} onClick={() => { setNote(""); setWriting(true); }}>{POST_PLACEHOLDER}</button></div>
      <p className="bvb-shape-sub" role="status">{note}</p></div>
    {questions.length > 0 && <section className="bv-club-questions" aria-labelledby="bv-club-questions-h"><h2 id="bv-club-questions-h" className="bvb-shape-h3 bvb-shape-sechead">{FOR_THE_MEETING}</h2>
      <ListRows>{questions.map((question, index) => <ListRow key={index} title={question} full />)}</ListRows></section>}
    {request.error ? <p className="bvb-field-error" role="alert">The discussion couldn’t load. <Button kind="text" size="compact" onClick={request.retry}>Try again</Button></p> : <>
      {posts.length > 0 || pinned ? <ListRows aria-busy={request.loading}>{pinned && <Post key={`pin-${pinned.id}`} pinned index={0} post={pinned} clubId={clubId} isMod={isMod} onChanged={refresh} onReported={() => setNote(REPORTED)} />}{posts.map((post, index) => <Post key={post.id} index={index + 1} post={post} clubId={clubId} isMod={isMod} onChanged={refresh} onReported={() => setNote(REPORTED)} />)}</ListRows>
        : !request.loading && locked.length === 0 && <p className="bvb-shape-sub">{NO_POSTS}</p>}
      {locked.length > 0 && <ListRows><ListRow full lead={<RowIcon icon={Lock} />} title={unlockAt(locked.length, lowestUnlock(locked))} action={<Button kind="text" size="compact" onClick={onUpdatePage}>{UPDATE_MY_PAGE}</Button>} /></ListRows>}
    </>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
    {next && <Button kind="secondary" busy={loadingMore} onClick={showOlder}>{loadingMore ? "Loading…" : OLDER_POSTS}</Button>}
    {writing && <WritePostSheet clubId={clubId} book={book} myPage={myPage} onClose={closeWriter} onPosted={() => { closeWriter(); refresh(); }} />}
  </section>;
}
