import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { getInvitePreview, joinClub } from "../../api/clubs.js";
import { ensureLibraryBook } from "../../api/reading.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { Check } from "lucide-react";
import { Button, ButtonLink, Cover, ListRow, ListRows, Loading } from "../blocks/index.js";
import ClubHero from "./ClubHero.jsx";
import "../../styles/ui-v2/club-bits.css";
import DeadLink from "../ui-v2/DeadLink.jsx";
import { authorLabel, useDocumentTitle, useRequest } from "../ui-v2/data.js";
import { useClubName } from "./ClubNameSheet.jsx";
import { clubColor, codeOf, meetingWhen, members as memberCount, named } from "./clubFormat.js";
import { NEXT_MEETING } from "./clubCopy.js";

// The invite page keeps out of search results for as long as it is open.
function useNoIndex() {
  useEffect(() => {
    const tag = document.createElement("meta");
    tag.name = "robots"; tag.content = "noindex";
    document.head.appendChild(tag);
    return () => tag.remove();
  }, []);
}

// /c/:token (a typed code lands here too). Public: someone with the link sees the club's name, colour, size, who invited them, what it is
// reading and when it next meets (when the server sends them).
// Signed in they can join; signed out they are sent to sign up and come back here.
export default function JoinClubPage() {
  useNoIndex();
  const { token } = useParams();
  const auth = useAuth(), navigate = useNavigate();
  const preview = useRequest(() => getInvitePreview(token), `club-invite:${token}`);
  const [addBook, setAddBook] = useState(true), [pending, setPending] = useState(false), [error, setError] = useState(""), [full, setFull] = useState(false), { withName, sheet: nameSheet } = useClubName();
  useDocumentTitle(preview.data ? `Join ${preview.data.name}` : "Join a club");
  if (preview.error) return preview.error.status === 404 ? <DeadLink title="This invite link isn’t working." to={auth.isAuthenticated ? "/clubs" : "/"} label={auth.isAuthenticated ? "Your clubs" : "Go to Bookvane"}>It may have expired or been stopped. Ask the person who sent it for a new link.</DeadLink> : <section className="bv-container"><p className="bvb-field-error" role="alert">This invitation couldn’t load. <Button kind="text" onClick={preview.retry}>Try again</Button></p></section>;
  if (!preview.data) return <section className="bv-container" aria-busy="true"><Loading lines={3} label="Opening invitation…" /></section>;
  const club = preview.data, book = club.current_book, owner = club.owner_name, when = club.next_meeting ? meetingWhen(club.next_meeting.starts_at) : "";
  const here = `/c/${token}`, returnTo = encodeURIComponent(here);
  const isFull = club.full || full;
  async function join() {
    if (pending) return;
    setPending(true); setError("");
    try {
      const finish = async displayName => {
        const joined = await joinClub(token, displayName);
        if (addBook && book?.book_id && joined.joined) { try { await ensureLibraryBook(book.book_id, { is_wanted: true }); } catch { /* joining worked; the shelf can be filled later */ } }
        navigate(`/clubs/${joined.id}`, { replace: true });
      };
      if (!await withName("Join club", finish, { explain: failure => (codeOf(failure) === "club_full" ? "This club is full right now." : null) })) setPending(false);
    } catch (failure) {
      if (codeOf(failure) === "club_full") setFull(true); else setError("You couldn’t join the club. Please try again.");
      setPending(false);
    }
  }
  const heroBook = book ? { title: book.title, cover_image_url: book.cover_image_url, authors: named(book.authors) } : null;
  return <section className="bv-container bvb-root"><div className="bvb-shape">
    <ClubHero bar={false} name={club.name} colour={clubColor(club)} covers={heroBook ? [heroBook] : []} countText={`${memberCount(club.member_count)} · private, invite-only`}>
      {owner && <p className="bvb-shape-sub">{owner} invited you to join</p>}
    </ClubHero>
    <div className="bvb-club-main">
      {book && <section aria-labelledby="bv-join-now-h"><h2 id="bv-join-now-h" className="bvb-shape-h3 bvb-shape-sechead">Now reading</h2>
        <ListRows><ListRow lead={<Cover book={heroBook} size="xs" />} title={book.title} detail={book.authors?.length > 0 ? authorLabel({ authors: named(book.authors) }) : undefined} action={<span />} /></ListRows></section>}
      {/* When the club next meets (the date only: a stranger never sees the place or the link). */}
      {when && <section aria-labelledby="bv-join-meeting-h"><h2 id="bv-join-meeting-h" className="bvb-shape-h3 bvb-shape-sechead">{NEXT_MEETING}</h2><p className="bvb-shape-body">{when}</p></section>}
      {isFull ? <div><p><strong>This club is full right now.</strong></p>{owner && <p>Ask {owner} to make room.</p>}</div>
        : auth.isLoading ? <div aria-busy="true" />
          : auth.isAuthenticated ? <div className="bvb-stack bvb-stack--col">
            {book && <label className="bvb-check"><input type="checkbox" checked={addBook} onChange={event => setAddBook(event.target.checked)} /><span className="bvb-check-box" aria-hidden="true"><Check /></span><span>Add {book.title} to my shelf</span></label>}
            <Button kind="primary" full busy={pending} onClick={join}>{pending ? "Joining…" : "Join the club"}</Button>
            {error && <p className="bvb-field-error" role="alert">{error}</p>}
          </div> : <div className="bvb-stack bvb-stack--col">
            <ButtonLink kind="primary" full to={`/register?ref=club&returnTo=${returnTo}`}>Sign up to join</ButtonLink>
            <p className="bvb-shape-sub">Already have an account? <ButtonLink kind="text" to={`/login?returnTo=${returnTo}`}>Sign in</ButtonLink></p>
          </div>}
      <p className="bvb-shape-sub">Clubs are private. Only members can see the discussion.</p>
    </div>
    {nameSheet}
  </div></section>;
}
