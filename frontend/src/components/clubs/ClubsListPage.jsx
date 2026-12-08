import { useState } from "react";
import { Users } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { listClubs } from "../../api/clubs.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useRequest } from "../ui-v2/data.js";
import { Button, Cover, Empty, ListRow, ListRows, Loading, Menu } from "../blocks/index.js";
import { ClubFormSheet } from "./ClubSheets.jsx";
import JoinSheet from "./JoinSheet.jsx";
import { HAS_NEW_LABEL, JOIN_A_CLUB, cardPlace, newPosts, readTo } from "./clubCopy.js";
import { dayDate, members as memberCount, meetingShort, pageOf, positionLabel } from "./clubFormat.js";
import "../../styles/ui-v2/shapes.css";
import "../../styles/ui-v2/club-bits.css";

// One club as a list row: the current book's cover at xs, the name (with the new-activity dot), who and what, and what is next. Everything comes from the
// list itself (current_book, next_checkpoint, my_progress), so a row makes no request of its own.
function ClubRow({ club }) {
  const book = club.current_book, next = club.next_checkpoint;
  const myPage = pageOf(club.my_progress, book?.page_count);
  const lead = book ? <Cover book={{ title: book.title, cover_image_url: book.cover, authors: [] }} size="xs" /> : undefined;
  const title = <>{club.name}{club.new_posts > 0 && <span className="bvb-shape-meta"> · {newPosts(club.new_posts)}</span>}
    {club.has_new && <><span className="bv-new-dot" aria-hidden="true" />{!(club.new_posts > 0) && <span className="bv-sr-only">{HAS_NEW_LABEL}</span>}</>}</>;
  const detail = <><span className="bvb-line">{memberCount(club.member_count)}{book ? ` · Now reading ${book.title}` : ""}</span>
    {(club.next_meeting_at || next || myPage != null) && <span className="bvb-line">{club.next_meeting_at && <>{meetingShort(club.next_meeting_at)}{(next || myPage != null) && " · "}</>}{next && <b>{readTo(positionLabel(next.unit, next.value), dayDate(next.due_on))}</b>}{next && myPage != null ? " · " : ""}{myPage != null ? cardPlace(myPage, !next) : ""}</span>}</>;
  return <ListRow lead={lead} title={title} detail={detail} full chevron to={`/clubs/${club.id}`} />;
}

// The clubs list (the List shape): the page title, one header action (Start a club) with Join a club behind ⋯, then the clubs as rows.
export default function ClubsListPage() {
  const auth = useAuth(), navigate = useNavigate();
  const [starting, setStarting] = useState(false), [joining, setJoining] = useState(false);
  const request = useRequest(() => listClubs(), `clubs:${auth.sessionGeneration}`);
  const clubs = request.data?.items || [];
  const start = <Button kind="primary" onClick={() => setStarting(true)}>Start a club</Button>;
  return <section className="bv-container bvb-root"><div className="bvb-shape">
    <div className="bvb-shape-sechead"><h1 className="bvb-shape-title">Your clubs</h1>
      <div className="bvb-stack">{clubs.length > 0 && start}<Menu label="Options for Your clubs" items={[{ id: "join", label: JOIN_A_CLUB, onSelect: () => setJoining(true) }]} /></div></div>
    {request.loading ? <Loading lines={3} label="Opening your clubs…" />
      : request.error ? <Empty error icon={Users} title="Your clubs couldn’t load." onRetry={request.retry}>Nothing has changed.</Empty>
        : clubs.length ? <ListRows>{clubs.map(club => <ClubRow key={club.id} club={club} />)}</ListRows>
          : <Empty icon={Users} title="Read together with friends." action={<Button kind="secondary" size="compact" onClick={() => setStarting(true)}>Start a club</Button>}>Clubs are private and invite-only.</Empty>}
  </div>
    {joining && <JoinSheet onClose={() => setJoining(false)} />}
    {starting && <ClubFormSheet open onClose={() => setStarting(false)} onSaved={saved => { setStarting(false); request.retry(); navigate(`/clubs/${saved.id}`, { state: { highlightInvite: true } }); }} />}
  </section>;
}
