import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, LayoutGrid, Lock, Menu as MenuIcon, Plus } from "lucide-react";
import { createList } from "../../api/profile.js";
import { authorLabel } from "../ui-v2/data.js";
import { useShare } from "../ui-v2/ShareButton.jsx";
import { Bookcase, BookcaseSkeleton, BubbleRow, Button, ButtonLink, Cover, ListBubble, ListRow, ListRows, Menu, NewBubble, PersonAvatar, AvatarRing, Sheet } from "../blocks/index.js";
import { AddBooksSheet, LinkSheet, ShareProfileSheet } from "./ProfileSheets.jsx";
import { EditProfileSheet } from "./ProfileSheets.jsx";
import { saveMessage } from "./profileForm.js";
import { useProfile } from "./profileState.js";
import "../../styles/ui-v2/profile-page.css";

const nameOf = (person, handle) => person.display_name || (handle ? `@${handle}` : "");

// ---- the head: avatar, three counts, name, bio, buttons ------------------------------------------------------------------

function Counts({ counts, own }) {
  const read = <><b>{counts.finished}</b> <span>read in {counts.year}</span></>;
  return <ul className="bvp-counts">
    <li><b>{counts.books}</b> <span>{counts.books === 1 ? "book" : "books"}</span></li>
    <li><b>{counts.lists}</b> <span>{counts.lists === 1 ? "list" : "lists"}</span></li>
    <li>{own ? <Link className="bvp-count-link" to="/reading-life">{read}</Link> : read}</li></ul>;
}

function ReadingNowSheet({ items, own, open, onClose }) {
  return <Sheet open={open} onClose={onClose} title="Reading now" width="list" cancelLabel="Close">
    <ListRows>{items.map(item => <ListRow key={`${item.entry_id ?? item.book_id}`} lead={<Cover book={item} size="xs" />} title={item.title} detail={authorLabel(item)} chevron
      to={own && item.entry_id != null ? `/my-books/${item.entry_id}` : `/book/${item.book_id}`} />)}</ListRows>
  </Sheet>;
}

function NewListSheet({ open, onClose }) { return open ? <NewListForm onClose={onClose} /> : null; }

function NewListForm({ onClose }) {
  const navigate = useNavigate();
  const [name, setName] = useState(""), [error, setError] = useState(""), [pending, setPending] = useState(false);
  const open = true;
  async function submit(event) {
    event?.preventDefault();
    if (!name.trim() || pending) return;
    setPending(true); setError("");
    try { const created = await createList(name.trim()); navigate(`/profile/lists/${created.id}`); } catch (requestError) {
      setError(requestError?.detail?.code === "list_limit" ? "You’ve reached 50 lists." : "We couldn’t make that list. Please try again."); setPending(false);
    }
  }
  return <Sheet open={open} onClose={() => !pending && onClose()} title="New list" primary={{ label: "Create list", busy: pending, props: { disabled: !name.trim(), onClick: submit } }}>
    <form onSubmit={submit} aria-busy={pending}>
      <div className="bv-field"><label htmlFor="bvp-new-list">List name</label><input id="bvp-new-list" value={name} maxLength={80} autoFocus onChange={event => setName(event.target.value)} /></div>
      {error && <p className="bv-field-error" role="alert">{error}</p>}
    </form>
  </Sheet>;
}

// ---- the controls ----------------------------------------------------------------------------------------------------------

function OwnIcons({ onAdd, onMenu }) {
  return <>
    <Button kind="icon" clear aria-label="Add" onClick={onAdd}><Plus aria-hidden="true" /></Button>
    <Button kind="icon" clear aria-label="Menu" onClick={onMenu}><MenuIcon aria-hidden="true" /></Button></>;
}

function VisitorMenu({ name, share }) {
  return <Menu clear label={`Options for ${name}`} title={name} items={[{ id: "share", label: "Share profile", onSelect: share.share }]} />;
}

// One page for the reader and their visitors (the visitor's has no controls). `own` is the reader looking at their own profile page (/profile);
// `visitor` is anyone looking at /u/{handle}, the owner included.
export function ProfileScreen({ own = false, person, handle, counts, readingNow = [], lists, listLink, bookcase, signedIn, back, children }) {
  const { profile, save, reload } = useProfile();
  const navigate = useNavigate();
  const [sheet, setSheet] = useState(null), [announce, setAnnounce] = useState(""), [error, setError] = useState(""), [shareAfter, setShareAfter] = useState(false);
  const name = nameOf(person, handle), isPublic = own ? Boolean(person.profile_public) : true;
  const share = useShare({ path: `/u/${handle}`, title: name, text: `${name}'s reading on Bookvane` });
  useEffect(() => {
    if (shareAfter && own && profile?.profile_public && profile.handle) { setShareAfter(false); share.share(); }
  }, [shareAfter, own, profile, share]);
  const shareProfile = () => (isPublic ? share.share() : setSheet("share"));
  async function makePrivate() {
    setError("");
    try { await save({ profile_public: false }); setAnnounce("Your profile is now private."); } catch (requestError) { setError(saveMessage(requestError)); }
  }
  const headline = handle ? <>{!isPublic && own && <Lock aria-hidden="true" />}{handle}</> : name;
  const reading = readingNow.length > 0;
  const closeSheet = () => setSheet(null);
  return <section className="bvp" aria-label="Profile">
    <div className="bvp-bar">
      {own ? <><span className="bvp-handle">{headline}</span><span className="bvp-bar-end"><OwnIcons onAdd={() => setSheet("add")} onMenu={() => setSheet("menu")} /></span></>
        : <><ButtonLink kind="icon" clear to={back || "/browse"} aria-label="Back" onClick={event => { if (window.history.length > 1 && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0 && !back) { event.preventDefault(); navigate(-1); } }}><ArrowLeft aria-hidden="true" /></ButtonLink>
          <span className="bvp-handle">{handle ? handle : name}</span><span className="bvp-bar-end"><VisitorMenu name={name} share={share} /></span></>}
    </div>
    <header className={`bvp-head${!own && !signedIn ? " bvp-head--join" : ""}`}>
      <div className="bvp-ring"><AvatarRing person={{ ...person, handle }} reading={reading} onOpen={() => setSheet("reading")} /></div>
      {counts && <Counts counts={counts} own={own} />}
      <h1 className="bvp-name">{name || "Your profile"}</h1>
      {person.bio && <p className="bvp-bio">{person.bio}</p>}
      {!own && !signedIn && <div className="bvp-join"><ButtonLink kind="primary" size="compact" to="/register?ref=share">Start your own shelf</ButtonLink></div>}
      <div className={`bvp-top${own ? "" : " bvp-top--visitor"}`}>
        <span className="bvp-dhandle">{headline}</span>
        {own && <><Button kind="secondary" size="compact" onClick={() => setSheet("edit")}>Edit profile</Button>
          <Button kind="secondary" size="compact" onClick={shareProfile}>Share profile</Button>
          <span className="bvp-dicons"><OwnIcons onAdd={() => setSheet("add")} onMenu={() => setSheet("menu")} /></span></>}
        {!own && <span className="bvp-dicons"><VisitorMenu name={name} share={share} /></span>}
      </div>
    </header>
    <p className="bv-sr-only" role="status" aria-live="polite">{announce || share.message}</p>
    {error && <p className="bv-field-error bvp-error" role="alert">{error}</p>}
    {children}
    {lists !== undefined && (own || lists.length > 0) && <BubbleRow label="Lists">
      {lists.map(item => <ListBubble key={item.id} list={item} to={listLink(item)} locked={own && !item.is_public} />)}
      {own && <NewBubble onClick={() => setSheet("new-list")} />}</BubbleRow>}
    {own && <>
      <EditProfileSheet profile={profile} open={sheet === "edit"} onClose={closeSheet} />
      <Sheet open={sheet === "add"} onClose={closeSheet} title="Add"><ListRows>
        <ListRow title="Add books" chevron onClick={() => setSheet("books")} /><ListRow title="New list" chevron onClick={() => setSheet("new-list")} /></ListRows></Sheet>
      <Sheet open={sheet === "menu"} onClose={closeSheet} title="Menu"><ListRows>
        <ListRow title="Settings" chevron to="/settings" /><ListRow title="Your reading life" chevron to="/reading-life" />
        {profile.handle && <ListRow title="Your link" detail={"bookvane.me/u/" + profile.handle} chevron onClick={() => setSheet("link")} />}
        <ListRow title={isPublic ? "Make private" : "Make public"} onClick={() => { closeSheet(); if (isPublic) makePrivate(); else setSheet("share"); }} /></ListRows></Sheet>
      <LinkSheet profile={profile} open={sheet === "link"} onClose={closeSheet} />
      <NewListSheet open={sheet === "new-list"} onClose={closeSheet} />
      <AddBooksSheet open={sheet === "books"} onClose={closeSheet} onAdded={() => { bookcase.reload(); reload(); }} />
      <ShareProfileSheet profile={profile} open={sheet === "share"} onClose={closeSheet} onPublic={() => { setAnnounce("Your profile is now public."); setShareAfter(true); }} />
    </>}
    <ReadingNowSheet items={readingNow} own={own} open={sheet === "reading"} onClose={closeSheet} />
    <BookcaseSection own={own} feed={bookcase} onAdd={() => setSheet("books")} />
  </section>;
}

// ---- the bookcase ------------------------------------------------------------------------------------------------------------

function BookcaseSection({ own, feed, onAdd }) {
  if (!own && !feed.loading && feed.books.length === 0) return null;
  return <section className="bvp-case" aria-labelledby="bvp-case-title">
    <h2 id="bvp-case-title" className="bvp-case-title"><LayoutGrid aria-hidden="true" />BOOKCASE</h2>
    {feed.loading ? <BookcaseSkeleton /> : feed.error && feed.books.length === 0 ? <p role="alert" className="bv-field-error bvp-error">We couldn’t load this just now. <Button kind="text" size="compact" onClick={feed.reload}>Try again</Button></p>
      : feed.books.length === 0 ? <div className="bvp-case-empty">
        <ul className="bvb-shelf"><li className="bvb-shelf-book"><button type="button" className="bvp-add-tile" onClick={onAdd}><Plus aria-hidden="true" />Add books</button></li></ul>
        <p className="bv-help">Choose the books you’d like people to see. Only what you add shows here.</p></div>
        : <Bookcase books={feed.books} hasMore={feed.hasMore} onMore={feed.more} />}
  </section>;
}

// While the reader's own page loads, or if it can't: the Menu is still there, so Settings (and Sign out inside it) is never out of reach.
export function OwnMenuBar() {
  const [open, setOpen] = useState(false);
  return <div className="bvp-fallback"><span className="bvp-bar-end"><Button kind="icon" clear aria-label="Menu" onClick={() => setOpen(true)}><MenuIcon aria-hidden="true" /></Button></span>
    <Sheet open={open} onClose={() => setOpen(false)} title="Menu"><ListRows><ListRow title="Settings" chevron to="/settings" /><ListRow title="Your reading life" chevron to="/reading-life" /></ListRows></Sheet></div>;
}

export function ProfileSkeleton({ colour, own = false }) {
  return <section className="bvp bvp--loading" aria-busy="true" aria-label="Profile">{own && <OwnMenuBar />}<p className="bv-sr-only" role="status">Loading…</p>
    <header className="bvp-head"><div className="bvp-ring"><span className="bvb-ring"><PersonAvatar person={{ avatar_color: colour }} size="profile" /></span></div>
      <div className="bvp-counts" aria-hidden="true"><i className="bvb-bar" /><i className="bvb-bar" /><i className="bvb-bar" /></div>
      <div className="bvp-name" aria-hidden="true"><i className="bvb-bar" /></div></header>
    <section className="bvp-case"><BookcaseSkeleton /></section></section>;
}

export function PrivateCard({ person, handle, signedIn, back }) {
  const navigate = useNavigate();
  return <section className="bvp bvp--private" aria-label="Profile">
    <div className="bvp-bar"><ButtonLink kind="icon" clear to={back || "/browse"} aria-label="Back" onClick={event => { if (window.history.length > 1 && !back && event.button === 0) { event.preventDefault(); navigate(-1); } }}><ArrowLeft aria-hidden="true" /></ButtonLink>
      <span className="bvp-handle"><Lock aria-hidden="true" />{handle}</span></div>
    <header className="bvp-private-head"><PersonAvatar person={{ ...person, handle }} size="profile" /><h1 className="bvp-name">{nameOf(person, handle)}</h1></header>
    <div className="bvp-private"><span className="bvp-medal"><Lock aria-hidden="true" /></span><p><b>This profile is private.</b></p>
      {!signedIn && <ButtonLink kind="primary" to="/register?ref=share">Start your own shelf</ButtonLink>}</div>
  </section>;
}

