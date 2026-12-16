import { useEffect, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { deleteClub, getClub, listClubs, getMembers, getReports, leaveClub, setSharing } from "../../api/clubs.js";
import { lookupLibraryBooks } from "../../api/reading.js";
import { readRequestCache } from "../../api/requestCache.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { ChevronDown } from "lucide-react";
import { Button, Empty, Loading, Tabs } from "../blocks/index.js";
import { useDocumentTitle, useRequest, validBookId } from "../ui-v2/data.js";
import BooksTab from "./BooksTab.jsx";
import ClubHero from "./ClubHero.jsx";
import { ReportedSheet } from "./ClubModeration.jsx";
import { AddBookSheet, ClubFormSheet, ConfirmSheet, HandOverLeaveSheet, InviteSheet } from "./ClubSheets.jsx";
import JoinSheet from "./JoinSheet.jsx";
import ReadingPlanSheet from "./ReadingPlanSheet.jsx";
import DiscussionTab from "./DiscussionTab.jsx";
import MeetingCard from "./MeetingCard.jsx";
import MeetingSheet from "./MeetingSheet.jsx";
import MembersTab, { MemberList } from "./MembersTab.jsx";
import SetupCard from "./SetupCard.jsx";
import ClubSwitcher from "./ClubSwitcher.jsx";
import Suggestions from "./Suggestions.jsx";
import { useSuggestionsOpen } from "./useSuggestionsOpen.js";
import NowReading from "./NowReading.jsx";
import { useUpdatePage } from "./useUpdatePage.jsx";
import { useWide } from "./useWide.js";
import { clubPeople } from "./clubPeople.js";
import { checkpointPage, clubColor, meetingDay, members as memberCount, named, nextCheckpoint, pageOf } from "./clubFormat.js";
import { NEXT_MEETING, ADD_PAST_BOOKS, CANCEL, CLUB_TABS, CLUB_TABS_LABEL, DELETE_CLUB, DELETE_CLUB_TEXT, EDIT_CLUB, EDIT_MEETING, INVITE_PEOPLE, MEMBERS, PLAN_THE_MEETING, JUST_YOU, YOU, YOUR_CLUBS, LEAVE_CLUB, LEAVE_TEXT, POSTS_OPEN_WHEN_BOOK, READING_PLAN, newPosts, deleteClubTitle, leaveTitle, reportedPosts } from "./clubCopy.js";
import "../../styles/ui-v2/club-bits.css";
import ClubPlanSheet from "../billing/ClubPlanSheet.jsx";
import { ExportSheet, PastMeetingsRow, PastMeetingsSheet } from "./ClubExtras.jsx";
import { EXPORT_CLUB_DATA } from "../billing/extrasCopy.js";
import { CLUB_PLAN } from "../billing/billingCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// A club: its name, (for owners and admins, the setup card until it's done), This week (where the club should be and where you are), and three tabs:
// Discussion, Books and Members. Members have no "…" menu at all; owners and admins have one for the rarely used things. One primary action per screen.
// `clubId`, `only` and `onGone` are for /clubs, which shows the club in place when the reader has exactly one: no back link, and Start / Join sit in the ⋯ menu.
// At /clubs/:clubId `only` comes from the cached club list.
export default function ClubPage({ notFound, clubId, only: onlyProp, onGone }) {
  const params0 = useParams();
  const id = validBookId(clubId ?? params0.clubId);
  const auth = useAuth(), navigate = useNavigate(), location = useLocation();
  // Whether this is the reader's only club comes from the club list the reader already has; it is asked for only when none is kept (a direct visit), so opening a club adds no request.
  const listKey = `clubs:${auth.sessionGeneration}`, kept = onlyProp === undefined ? readRequestCache(listKey) : null;
  const clubs = useRequest(() => listClubs(), listKey, onlyProp === undefined && auth.isAuthenticated && !kept);
  const only = onlyProp ?? (kept ?? clubs).data?.items?.length === 1;
  const [params, setParams] = useSearchParams();
  const [version, setVersion] = useState(0), [sheet, setSheet] = useState(location.state?.highlightInvite ? "invite" : null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [shared, setShared] = useState(null), [newPlan, setNewPlan] = useState(null), [exported, setExported] = useState("");
  const club = useRequest(() => getClub(id), `club:${id}:${auth.sessionGeneration}`, Boolean(id));
  const people = useRequest(() => getMembers(id), `club-members:${id}:${auth.sessionGeneration}`, Boolean(id));
  const data = club.data;
  const mod = Boolean(data) && data.me.role !== "member", owner = data?.me.role === "owner";
  const current = data?.books.find(book => book.status === "current");
  const reports = useRequest(() => getReports(id), `club-reports:${id}:${auth.sessionGeneration}:${version}`, Boolean(id) && mod);
  const shelf = useRequest(() => lookupLibraryBooks([current.book_id]), `club-shelf:${id}:${current?.book_id}:${auth.sessionGeneration}:${version}`, Boolean(id) && Boolean(current));
  const refresh = () => { setVersion(value => value + 1); club.retry(); people.retry(); };
  const book = current ? { ...current, authors: named(current.authors) } : null;
  const update = useUpdatePage({ book, onChanged: refresh });
  const sug = useSuggestionsOpen(id, data?.vote_closes_at, version, Boolean(id) && Boolean(data) && params.get("tab") === "books");
  const wide = useWide();
  // Arriving from Start a club, or from a one-member club's card, opens Invite people once; the state is cleared so Back or a refresh does not open it again.
  useEffect(() => { if (location.state?.highlightInvite) navigate(location.pathname, { replace: true, state: null }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const meeting = data?.next_meeting || null;
  useDocumentTitle(data?.name);
  if (!id || club.error?.status === 404) return notFound;
  if (club.error) return <section className="bv-container"><Empty page error title="This club couldn’t load." onRetry={club.retry}>Nothing has changed.</Empty></section>;
  if (!data) return <section className="bv-container" aria-busy="true"><Loading covers={1} lines={3} label="Opening club…" /></section>;
  const list = people.data?.items || [], me = list.find(member => member.me);
  const myProgress = data.me.progress ?? me?.progress ?? null; // the club detail sends your own progress (a big club's members list may not hold you)
  const myPage = pageOf(myProgress, current?.page_count), next = current ? nextCheckpoint(current, myPage) : null;
  const onShelf = shelf.data ? Boolean(shelf.data.items?.some(item => item.book_id === current.book_id && item.entry_id != null)) : undefined;
  const sharing = shared ?? data.me.share_progress;
  const left = data.effective_cap == null ? null : Math.max(0, data.effective_cap - data.member_count);
  const tab = CLUB_TABS.some(([key]) => key === params.get("tab")) ? params.get("tab") : "discussion";
  const close = () => { setSheet(null); setError(""); };
  const changeTab = key => setParams(before => { const after = new URLSearchParams(before); after.set("tab", key); return after; }, { replace: true });
  async function toggleSharing(value) {
    setShared(value);
    try { await setSharing(id, value); people.retry(); club.retry(); setShared(null); return true; } catch { setShared(null); return false; }
  }
  async function leave(successor) {
    setBusy(true); setError("");
    try { await leaveClub(id, successor); navigate("/clubs", { replace: true }); onGone?.(); } catch { setError("You couldn’t leave the club. Please try again."); setBusy(false); }
  }
  async function remove() {
    setBusy(true); setError("");
    try { await deleteClub(id); navigate("/clubs", { replace: true }); onGone?.(); } catch { setError(SAVE_FAILED); setBusy(false); }
  }
  // The ⋯ menu for everyone: what this reader may do, then the danger items last (Leave club, and Delete club for owners).
  const items = [
    ...(mod ? [
      { id: "invite", label: INVITE_PEOPLE, onSelect: () => setSheet("invite") },
      { id: "edit", label: EDIT_CLUB, onSelect: () => setSheet("edit") },
      ...(owner && data.billing?.can_buy ? [{ id: "clubplan", label: CLUB_PLAN, onSelect: () => setSheet("clubplan") }] : []),
      ...(owner ? [{ id: "export", label: EXPORT_CLUB_DATA, onSelect: () => setSheet("export") }] : []),
      ...(data.next_meeting === null || meeting ? [{ id: "meeting", label: meeting ? EDIT_MEETING : PLAN_THE_MEETING, onSelect: () => setSheet("meeting") }] : []),
      ...(current ? [{ id: "plan", label: READING_PLAN, onSelect: () => setSheet("plan") }] : []),
      { id: "past", label: ADD_PAST_BOOKS, onSelect: () => setSheet("past") },
      { id: "reports", label: reportedPosts(reports.data?.items?.length ?? 0), onSelect: () => setSheet("reports") },
    ] : []),
    ...(!owner || data.member_count > 1 ? [{ id: "leave", label: LEAVE_CLUB, danger: true, onSelect: () => setSheet("leave") }] : []),
    ...(owner ? [{ id: "delete", label: DELETE_CLUB, danger: true, onSelect: () => setSheet("delete") }] : []),
  ];
  const planMeeting = mod && data.next_meeting === null && <section aria-labelledby="bv-club-nomeeting-h"><h2 id="bv-club-nomeeting-h" className="bvb-shape-h3 bvb-shape-sechead">{NEXT_MEETING}</h2><Button kind="text" onClick={() => setSheet("meeting")}>{PLAN_THE_MEETING}</Button></section>;
  const pastRow = <PastMeetingsRow club={data} owner={owner} onOpen={() => setSheet("pastmeetings")} onPlan={owner && data.billing?.can_buy ? () => setSheet("clubplan") : null} />;
  const meetingBlock = <>{exported && <p className="bvb-shape-sub" role="status">{exported}</p>}{meeting ? <MeetingCard key={meeting.id} clubId={id} meeting={meeting} onAnswered={people.retry} /> : planMeeting || null}{pastRow}</>;
  const vote = <Suggestions clubId={id} mod={mod} version={version} closes={data.vote_closes_at || null} onChanged={refresh} />;
  const tabItems = CLUB_TABS.map(([key, text]) => ({ id: key, label: text, ...(key === "discussion" && data.new_posts > 0 ? { count: newPosts(data.new_posts) } : {}) }));
  const panel = key => key === "discussion" ? (current ? <DiscussionTab clubId={id} book={current} myPage={myPage} myName={me?.name} isMod={mod} refreshKey={version} onChanged={refresh} target={checkpointPage(next, current.page_count)} questions={meeting?.questions || []} /> : <p className="bvb-shape-sub">{POSTS_OPEN_WHEN_BOOK}</p>)
    : key === "books" ? <BooksTab onSuggest={mod && sug.ready && !sug.open ? () => setSheet("suggest") : null} clubId={id} books={data.books} current={book} next={next} mod={mod} onAddBook={() => setSheet("book")} onEditPlan={() => setSheet("plan")} onChanged={refresh} choose={wide ? null : vote} />
      : <MembersTab onPlan={owner && data.billing?.can_buy ? () => setSheet("clubplan") : null} onInvite={() => setSheet("invite")} club={data} list={list} pageCount={current?.page_count} mod={mod} owner={owner} sharing={sharing} onToggleSharing={toggleSharing} onChanged={refresh} />;
  const setup = mod && <SetupCard club={data} current={current} onChooseBook={() => setSheet("book")} onMakePlan={() => setSheet("plan")} onInvite={() => setSheet("invite")} />;
  const now = (book || !mod) && <NowReading book={book} people={list} summary={data.progress_summary || null} next={next} myPage={myPage} mine={myProgress} myName={me?.name || YOU} onShelf={onShelf} update={update} meetingDay={meeting ? meetingDay(meeting.starts_at) : ""} />;
  const tabs = <Tabs label={CLUB_TABS_LABEL} tabs={tabItems} value={tab} onChange={changeTab}>{panel}</Tabs>;
  const members = <div><h2 className="bvb-shape-h3 bvb-shape-sechead">{MEMBERS}</h2><MemberList club={data} list={list} pageCount={current?.page_count} mod={mod} owner={owner} onChanged={refresh} /></div>;
  return <section className="bv-container bvb-root">
    <div className="bvb-shape bvb-club">
      <ClubHero noBack={only} lead={only ? <Button kind="text" onClick={() => setSheet("clubs")}>{YOUR_CLUBS}<ChevronDown aria-hidden="true" /></Button> : null} name={data.name} colour={clubColor(data)} people={clubPeople(list)} total={data.member_count} countText={data.member_count === 1 ? JUST_YOU : memberCount(data.member_count)} menu={{ label: `Options for ${data.name}`, items }}>{!wide && now}</ClubHero>
      {wide ? <div className="bvb-club-grid"><div className="bvb-club-main">{setup}{now}{tabs}</div><aside className="bvb-club-aside">{meetingBlock}{vote}{members}</aside></div>
        : <div className="bvb-club-main">{setup}{meetingBlock}{tabs}</div>}
    </div>
    {sheet === "start" && <ClubFormSheet open onClose={close} onSaved={saved => { close(); navigate(`/clubs/${saved.id}`, { state: { highlightInvite: true } }); }} />}
    {sheet === "join" && <JoinSheet onClose={close} />}
    {sheet === "clubs" && <ClubSwitcher club={data} book={current} onClose={close} onStart={() => setSheet("start")} onJoin={() => setSheet("join")} />}
    {sheet === "suggest" && <AddBookSheet open suggest onClose={close} clubId={id} onAdded={() => { close(); refresh(); }} />}
    {sheet === "invite" && <InviteSheet open onClose={() => { close(); refresh(); }} clubId={id} left={left} />}
    {sheet === "clubplan" && <ClubPlanSheet club={data} onClose={close} onChanged={refresh} />}
    {sheet === "export" && <ExportSheet clubId={id} onClose={close} onDone={line => { setExported(line); close(); }} />}
    {sheet === "pastmeetings" && <PastMeetingsSheet clubId={id} onClose={close} />}
    {sheet === "edit" && <ClubFormSheet open club={data} onClose={close} onSaved={() => { close(); refresh(); }} />}
    {sheet === "past" && <AddBookSheet open past onClose={close} clubId={id} onAdded={() => { close(); changeTab("books"); refresh(); }} />}
    {sheet === "book" && <AddBookSheet open onClose={close} clubId={id} hasCurrent={Boolean(current)} onAdded={added => { setNewPlan(added.now ? added.id : null); setSheet(added.now ? "plan-new" : null); refresh(); }} />}
    {sheet === "plan" && current && <ReadingPlanSheet clubId={id} book={current} onClose={close} onChanged={refresh} />}
    {sheet === "plan-new" && data.books.some(item => item.id === newPlan) && <ReadingPlanSheet clubId={id} book={data.books.find(item => item.id === newPlan)} fresh onClose={close} onChanged={refresh} />}
    {sheet === "meeting" && <MeetingSheet clubId={id} meeting={meeting} onClose={close} onSaved={() => { close(); refresh(); }} />}
    {sheet === "reports" && <ReportedSheet clubId={id} items={reports.data?.items || []} onClose={close} onChanged={() => { reports.retry(); refresh(); }} />}
    {sheet === "leave" && owner && <HandOverLeaveSheet title={leaveTitle(data.name)} members={list} pending={busy} error={error} onClose={close} onConfirm={leave} />}
    {sheet === "leave" && !owner && <ConfirmSheet title={leaveTitle(data.name)} text={LEAVE_TEXT} confirmLabel={LEAVE_CLUB} cancelLabel={CANCEL} pending={busy} error={error} onClose={close} onConfirm={() => leave()} />}
    {sheet === "delete" && <ConfirmSheet title={deleteClubTitle(data.name)} text={DELETE_CLUB_TEXT} confirmLabel={DELETE_CLUB} cancelLabel={CANCEL} danger pending={busy} error={error} onClose={close} onConfirm={remove} />}
  </section>;
}
