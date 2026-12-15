import { useState } from "react";
import { ArrowRight, BookOpen, ChevronRight, Plus, Users } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { listClubs } from "../../api/clubs.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useRequest } from "../ui-v2/data.js";
import { BookEdge, Button, Cover, Empty, Loading } from "../blocks/index.js";
import ClubPage from "./ClubPage.jsx";
import { ClubFormSheet } from "./ClubSheets.jsx";
import JoinSheet from "./JoinSheet.jsx";
import { HAS_NEW_LABEL, INVITE_PEOPLE, JOIN_A_CLUB, NEXT_MEETING, START_A_CLUB, cardPlace, newPosts, readTo } from "./clubCopy.js";
import { checkpointShare, dayDate, members as memberCount, meetingShort, pageOf, positionLabel, shareOf } from "./clubFormat.js";
import "../../styles/ui-v2/shapes.css";
import "../../styles/ui-v2/club-bits.css";

// One club as a card: the current book's cover, the name (with the new-activity dot), who and what, the next step in green, your page against the target, and the next
// meeting. Everything comes from the list itself, so a card makes no request of its own. The whole card is one link; no buttons inside.
function ClubCard({ club }) {
  const book = club.current_book, next = club.next_checkpoint, alone = club.member_count === 1;
  const myPage = pageOf(club.my_progress, book?.page_count);
  const mine = shareOf(club.my_progress, book?.page_count), target = next ? checkpointShare(next, book?.page_count) : null;
  const target_text = next ? readTo(positionLabel(next.unit, next.value), dayDate(next.due_on)) : "";
  return <li><Link className="bvb-clubcard" to={`/clubs/${club.id}`} state={alone ? { highlightInvite: true } : undefined}>
    {book ? <Cover book={{ title: book.title, cover_image_url: book.cover, authors: [] }} size="s" /> : <span className="bvb-clubcard-blank" aria-hidden="true"><BookOpen /></span>}
    <span className="bvb-clubcard-body">
      <span className="bvb-clubcard-name">{club.name}{club.has_new && <><span className="bv-new-dot" aria-hidden="true" />{!(club.new_posts > 0) && <span className="bv-sr-only">{HAS_NEW_LABEL}</span>}</>}</span>
      {club.new_posts > 0 && <span className="bvb-clubcard-new">{newPosts(club.new_posts)}</span>}
      <span className="bvb-shape-meta">{memberCount(club.member_count)}{book ? ` · Now reading ${book.title}` : ""}</span>
      {alone ? <><span className="bvb-clubcard-step">{INVITE_PEOPLE}<ArrowRight aria-hidden="true" /></span>{next && <span className="bvb-shape-meta">{target_text}</span>}</>
        : next && <span className="bvb-clubcard-step">{target_text}</span>}
      {mine != null && <><BookEdge value={mine * 100} label={`Your place in ${book.title}`} readTo={target != null ? target * 100 : undefined} />{myPage != null && <span className="bvb-shape-meta">{cardPlace(myPage, true)}</span>}</>}
      {club.next_meeting_at && <span className="bvb-clubcard-meet">{NEXT_MEETING} {meetingShort(club.next_meeting_at)}</span>}
    </span>
    <ChevronRight className="bvb-clubcard-chev" aria-hidden="true" />
  </Link></li>;
}

// The clubs page shows the least that gets the reader to their club: none, start or join; one, the club itself (in place, the address stays /clubs); several, a chooser.
export default function ClubsListPage() {
  const auth = useAuth(), navigate = useNavigate();
  const [starting, setStarting] = useState(false), [joining, setJoining] = useState(false);
  const request = useRequest(() => listClubs(), `clubs:${auth.sessionGeneration}`);
  const clubs = request.data?.items || [];
  if (!request.loading && !request.error && clubs.length === 1) return <ClubPage key={clubs[0].id} clubId={String(clubs[0].id)} only onGone={request.retry} />;
  return <section className="bv-container bvb-root bv-clubs-list"><div className={`bvb-shape${clubs.length !== 1 ? " bvb-shape--full" : ""}`}>
    <div className="bvb-shape-sechead"><h1 className="bvb-shape-title">Your clubs</h1>{clubs.length > 1 && <Button kind="text" onClick={() => setJoining(true)}>{JOIN_A_CLUB}</Button>}</div>
    {request.loading ? <Loading lines={3} label="Opening your clubs…" />
      : request.error ? <Empty error icon={Users} title="Your clubs couldn’t load." onRetry={request.retry}>Nothing has changed.</Empty>
        : clubs.length ? <ul className="bvb-clubcards">{clubs.map(club => <ClubCard key={club.id} club={club} />)}
          <li><button type="button" className="bvb-clubcard bvb-clubcard--new bvb-tap" onClick={() => setStarting(true)}><span className="bvb-clubcard-plus" aria-hidden="true"><Plus /></span>{START_A_CLUB}</button></li></ul>
          : <Empty page icon={Users} title="Read together with friends." action={<div className="bvb-stack"><Button kind="primary" onClick={() => setStarting(true)}>{START_A_CLUB}</Button><Button kind="text" onClick={() => setJoining(true)}>{JOIN_A_CLUB}</Button></div>}>Clubs are private and invite-only.</Empty>}
  </div>
    {joining && <JoinSheet onClose={() => setJoining(false)} />}
    {starting && <ClubFormSheet open onClose={() => setStarting(false)} onSaved={saved => { setStarting(false); request.retry(); navigate(`/clubs/${saved.id}`, { state: { highlightInvite: true } }); }} />}
  </section>;
}
