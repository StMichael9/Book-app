import { useRef, useState } from "react";
import { Lock, Pin } from "lucide-react";
import { deletePost, getPosts, getReplies } from "../../api/clubs.js";
import { useRequest } from "../ui-v2/data.js";
import { Avatar, Button, ListRow, ListRows, Menu, RowIcon } from "../blocks/index.js";
import { ConfirmSheet } from "./ClubSheets.jsx";
import { EditPostSheet, ReportSheet, WritePostSheet } from "./PostSheets.jsx";
import { ago, anchorPage, partAt, planParts, positionLabel } from "./clubFormat.js";
import { colourFor } from "./clubPeople.js";
import { POST_DELETED, POST_PLACEHOLDER, CANCEL, CANT_UNDO, DELETE_POST, DELETE_POST_TITLE, EDIT_POST, FOR_THE_MEETING, NO_POSTS, OLDER_POSTS, REMOVE_POST, REPLY, REPORTED, REPORT_POST, THIS_WEEK, WRITE_A_POST, YOU, partRange, pinnedBy, removePostTitle, repliesOf, unlockAt, upTo } from "./clubCopy.js";

// The ⋯ menu of a post or a reply, and the sheets behind it: your own can be edited or deleted; other people's reported, and removed too by owners and admins.
function usePostMenu({ post, clubId, isMod, onChanged, onReported }) {
  const [sheet, setSheet] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function remove() {
    setBusy(true); setError("");
    try { await deletePost(clubId, post.id); setBusy(false); setSheet(null); onChanged(post); } catch { setError("That couldn’t be saved. Please try again."); setBusy(false); }
  }
  const items = post.mine
    ? [{ id: "edit", label: EDIT_POST, onSelect: () => setSheet("edit") }, { id: "delete", label: DELETE_POST, danger: true, onSelect: () => setSheet("delete") }]
    : [{ id: "report", label: REPORT_POST, onSelect: () => setSheet("report") }, ...(isMod ? [{ id: "remove", label: REMOVE_POST, danger: true, onSelect: () => setSheet("remove") }] : [])];
  const close = () => { setSheet(null); setError(""); };
  const sheets = <>
    {sheet === "edit" && <EditPostSheet clubId={clubId} post={post} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); onChanged(post); }} />}
    {sheet === "report" && <ReportSheet clubId={clubId} post={post} onClose={() => setSheet(null)} onReported={() => { setSheet(null); onReported(); }} />}
    {sheet === "delete" && <ConfirmSheet title={DELETE_POST_TITLE} text={CANT_UNDO} confirmLabel={DELETE_POST} cancelLabel={CANCEL} danger pending={busy} error={error} onClose={close} onConfirm={remove} />}
    {sheet === "remove" && <ConfirmSheet title={removePostTitle(post.author.name)} text={CANT_UNDO} confirmLabel={REMOVE_POST} cancelLabel={CANCEL} danger pending={busy} error={error} onClose={close} onConfirm={remove} />}
  </>;
  return { items, sheets };
}

const byTime = (a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id - b.id;
const merge = (...lists) => [...new Map(lists.flat().map(reply => [reply.id, reply])).values()].sort(byTime);

// Reply and "{n} replies" under a post, and its thread: the replies indented under it, then "Reply to {name}", which opens the write sheet in reply mode.
// Shown only when the server sends replies for the post (reply_count). The first three come with the post; the rest are fetched when the thread opens.
function Replies({ post, clubId, isMod, onReported }) {
  const [open, setOpen] = useState(false), [full, setFull] = useState(null), [local, setLocal] = useState([]), [writing, setWriting] = useState(false), [failed, setFailed] = useState(false);
  const shown = full || merge(post.replies || [], local), count = full ? full.length : Math.max(post.reply_count || 0, shown.length);
  async function load() {
    setFailed(false);
    try {
      let all = [], after;
      for (let round = 0; round < 20; round += 1) { const page = await getReplies(clubId, post.id, after); all = all.concat(page.items || []); if (!page.next_after) break; after = page.next_after; }
      setFull(merge(all)); setLocal([]);
    } catch { setFailed(true); }
  }
  const show = () => { setOpen(true); if (!full && count > shown.length) load(); };
  const name = post.author?.name || "";
  return <>
    <div className="bvb-post-actions">
      {!post.deleted && <Button kind="text" size="compact" onClick={() => { show(); setWriting(true); }}>{REPLY}</Button>}
      {count > 0 && <Button kind="text" size="compact" aria-expanded={open} onClick={() => (open ? setOpen(false) : show())}>{repliesOf(count)}</Button>}
    </div>
    {open && <div className="bvb-thread">
      {shown.length > 0 && <ListRows>{shown.map(reply => <Post key={reply.id} post={reply} reply clubId={clubId} isMod={isMod} onChanged={load} onReported={onReported} />)}</ListRows>}
      {failed && <p className="bvb-field-error" role="alert">More replies couldn’t load. <Button kind="text" size="compact" onClick={load}>Try again</Button></p>}
    </div>}
    {writing && <WritePostSheet clubId={clubId} replyTo={{ id: post.id, name }} onClose={() => setWriting(false)} onPosted={created => { setWriting(false); setOpen(true); if (full) setFull(merge(full, [created])); else setLocal(list => merge(list, [created])); }} />}
  </>;
}

const metaOf = post => [post.anchor ? upTo(positionLabel(post.anchor.unit, post.anchor.value)) : "", ago(post.created_at)].filter(Boolean).join(" · ");

// One post (or reply), as an avatar row with its full text: who, how far it is up to (or "no spoilers"), when, its own ⋯ menu, then Reply and the thread.
function Post({ post, clubId, isMod, reply = false, onChanged, onReported }) {
  const { items, sheets } = usePostMenu({ post, clubId, isMod, onChanged, onReported });
  const name = post.mine ? YOU : post.author.name;
  const meta = reply ? ago(post.created_at) : metaOf(post);
  return <ListRow full lead={<Avatar name={name} colour={colourFor(post.author.name)} size={reply ? "s" : "m"} />} title={<>{name} <span className="bvb-shape-meta">{meta}</span></>} detail={post.body}
    action={<Menu clear label={`Options for the post by ${name}`} items={items} />}
    after={<><div className="bvb-post-after">{!reply && post.reply_count !== undefined && <Replies post={post} clubId={clubId} isMod={isMod} onReported={onReported} />}</div>{sheets}</>} />;
}

// A post its author deleted that still has replies: one muted line, no name, avatar or menu, and the replies under it as normal.
function DeletedPost({ post, clubId, isMod, onReported }) {
  return <ListRow full title={<span className="bvb-shape-meta">{POST_DELETED}</span>} action={<span />}
    after={post.reply_count !== undefined && <div className="bvb-post-after"><Replies post={post} clubId={clubId} isMod={isMod} onReported={onReported} /></div>} />;
}

// The pinned post an owner or admin left, as an announcement: its own card above everything, in the book face, labelled with who pinned it. Not repeated in the feed.
function Announcement({ post, clubId, isMod, onChanged, onReported }) {
  const { items, sheets } = usePostMenu({ post, clubId, isMod, onChanged, onReported });
  return <article className="bvb-announce" aria-label={pinnedBy(post.author.name, post.author.role)}>
    <div className="bvb-announce-head"><span className="bvb-shape-pin"><Pin aria-hidden="true" />{pinnedBy(post.author.name, post.author.role)}</span>
      <Menu clear label={`Options for the post by ${post.mine ? YOU : post.author.name}`} items={items} /></div>
    <p className="bvb-announce-body">{post.body}</p>
    {post.reply_count !== undefined && <div className="bvb-post-after"><Replies post={post} clubId={clubId} isMod={isMod} onReported={onReported} /></div>}
    {sheets}
  </article>;
}

// The lowest point at which the posts further on open.
const lowestUnlock = locked => {
  const pages = locked.filter(post => post.unlocks_at?.unit === "pages").map(post => post.unlocks_at.value), percents = locked.filter(post => post.unlocks_at?.unit === "percent").map(post => post.unlocks_at.value);
  return pages.length ? positionLabel("pages", Math.min(...pages)) : percents.length ? positionLabel("percent", Math.min(...percents)) : "";
};

// Discussion: the pinned announcement, the compose prompt, then the posts grouped by the reading plan's parts (newest part first, "This week" on the part with the
// club's target), and the parts further on than you are as one closed line each. A club with no plan has one list.
export default function DiscussionTab({ clubId, book, myPage, myName = "", isMod, refreshKey, onChanged, target = null, questions = [] }) {
  const request = useRequest(() => getPosts(clubId, book.id), `club-posts:${clubId}:${book.id}:${refreshKey}`);
  const [more, setMore] = useState(null), [loadingMore, setLoadingMore] = useState(false), [writing, setWriting] = useState(false), [note, setNote] = useState(""), [error, setError] = useState("");
  // A deleted post kept for its replies has no author or body: it shows as a muted line, with its replies under it.
  const items = [...(request.data?.items || []), ...(more?.items || [])];
  const next = more ? more.next_before : request.data?.next_before;
  const pin = request.data?.pinned, pinned = pin && !pin.locked && !pin.hidden && pin.body ? pin : null;
  const posts = items.filter(post => !post.locked && !post.hidden && post.id !== pinned?.id), locked = items.filter(post => post.locked);
  const parts = planParts(book), week = partAt(parts, target)?.number;
  async function showOlder() {
    setLoadingMore(true);
    try { const older = await getPosts(clubId, book.id, next); setMore(current => ({ items: [...(current?.items || []), ...older.items], next_before: older.next_before })); } catch { setError("More posts couldn’t load. Try again."); }
    setLoadingMore(false);
  }
  const refresh = () => { setMore(null); onChanged(); };
  const compose = useRef(null);
  const closeWriter = () => { setWriting(false); requestAnimationFrame(() => compose.current?.focus()); };
  const row = post => post.deleted ? <DeletedPost key={post.id} post={post} clubId={clubId} isMod={isMod} onReported={() => setNote(REPORTED)} /> : <Post key={post.id} post={post} clubId={clubId} isMod={isMod} onChanged={refresh} onReported={() => setNote(REPORTED)} />;
  const partOfPost = post => partAt(parts, anchorPage(post.anchor, book.page_count)), partOfLocked = post => partAt(parts, anchorPage(post.unlocks_at, book.page_count));
  const general = parts.length ? posts.filter(post => !partOfPost(post)) : posts;
  const groups = parts.length ? [...parts].reverse().map(part => ({ part, posts: posts.filter(post => partOfPost(post)?.number === part.number) })).filter(group => group.posts.length > 0) : [];
  const closed = parts.length ? parts.map(part => ({ part, list: locked.filter(post => partOfLocked(post)?.number === part.number) })).filter(group => group.list.length > 0) : [];
  const unplaced = parts.length ? locked.filter(post => !partOfLocked(post)) : locked;
  const empty = !pinned && posts.length === 0 && locked.length === 0;
  return <section aria-label="Discussion" className="bvb-tabgap">
    {pinned && <Announcement post={pinned} clubId={clubId} isMod={isMod} onChanged={refresh} onReported={() => setNote(REPORTED)} />}
    <div><div className="bv-club-compose"><Avatar name={myName || YOU} colour={colourFor(myName)} size="m" />
      <button ref={compose} type="button" className="bv-club-compose-field" aria-label={WRITE_A_POST} onClick={() => { setNote(""); setWriting(true); }}>{POST_PLACEHOLDER}</button></div>
      <p className="bvb-shape-sub" role="status">{note}</p></div>
    {questions.length > 0 && <section className="bv-club-questions" aria-labelledby="bv-club-questions-h"><h2 id="bv-club-questions-h" className="bvb-shape-h3 bvb-shape-sechead">{FOR_THE_MEETING}</h2>
      <ListRows>{questions.map((question, index) => <ListRow key={index} title={question} full action={<span />} />)}</ListRows></section>}
    {request.error ? <p className="bvb-field-error" role="alert">The discussion couldn’t load. <Button kind="text" size="compact" onClick={request.retry}>Try again</Button></p> : <>
      {general.length > 0 && <ListRows aria-busy={request.loading}>{general.map(row)}</ListRows>}
      {groups.map(({ part, posts: list }) => <section key={part.number} aria-labelledby={`bv-club-part-${part.number}`} className="bvb-part">
        <h3 id={`bv-club-part-${part.number}`} className="bvb-part-head"><span>{partRange(part.number, part.from, part.to)}</span>{part.number === week && <em>{THIS_WEEK}</em>}</h3>
        <ListRows>{list.map(row)}</ListRows></section>)}
      {empty && !request.loading && <p className="bvb-shape-sub">{NO_POSTS}</p>}
      {(closed.length > 0 || unplaced.length > 0) && <ListRows>
        {closed.map(({ part, list }) => <ListRow key={part.number} full lead={<RowIcon icon={Lock} />} title={<>{partRange(part.number, part.from, part.to)}{part.number === week && <> <em className="bvb-week">{THIS_WEEK}</em></>}</>} detail={unlockAt(list.length, lowestUnlock(list))} action={<span />} />)}
        {unplaced.length > 0 && <ListRow full lead={<RowIcon icon={Lock} />} title={unlockAt(unplaced.length, lowestUnlock(unplaced))} action={<span />} />}</ListRows>}
    </>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
    {next && <div><Button kind="secondary" busy={loadingMore} onClick={showOlder}>{loadingMore ? "Loading…" : OLDER_POSTS}</Button></div>}
    {writing && <WritePostSheet clubId={clubId} book={book} myPage={myPage} onClose={closeWriter} onPosted={() => { closeWriter(); refresh(); }} />}
  </section>;
}
