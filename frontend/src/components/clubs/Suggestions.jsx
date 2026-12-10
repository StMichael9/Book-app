import { useState } from "react";
import { closeVote, getSuggestions, removeSuggestion, setVote } from "../../api/clubs.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useRequest } from "../ui-v2/data.js";
import { Button, Cover, ListRow, ListRows, Menu } from "../blocks/index.js";
import { AddBookSheet, ConfirmSheet } from "./ClubSheets.jsx";
import { meetingShort } from "./clubFormat.js";
import { CANCEL, CHOOSE_NEXT_BOOK, CLOSE_THE_VOTE, SUGGEST_A_BOOK, VOTE, VOTED, chosenLine, removeBookLabel, voteCloses, votesOf } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";
const authorOf = book => { const first = book?.authors?.[0]; return typeof first === "string" ? first : first?.name || ""; };

// Choose the next book: members suggest books and vote (a toggle, as many as they like); owners and admins close the vote, and the top book becomes
// Up next. If the club can't be asked, the card simply isn't there.
export default function Suggestions({ clubId, mod, closes = null, onChanged, version: outer = 0 }) {
  const auth = useAuth();
  const [version, setVersion] = useState(0), [sheet, setSheet] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [chosen, setChosen] = useState(null), [local, setLocal] = useState({});
  const request = useRequest(() => getSuggestions(clubId), `club-suggestions:${clubId}:${auth.sessionGeneration}:${outer}:${version}`);
  if (request.error || (!request.data && !chosen)) return null;
  const items = (request.data?.items || []).map(item => (local[item.id] ? { ...item, ...local[item.id] } : item));
  // Shown only while the vote is open or has suggestions; otherwise owners and admins suggest from Up next on the Books tab.
  if (!items.length && !closes && !chosen) return null;
  const reload = () => { setLocal({}); setVersion(value => value + 1); };
  async function vote(item) {
    const want = !item.my_vote;
    setError(""); setLocal(current => ({ ...current, [item.id]: { my_vote: want, votes: Math.max(0, item.votes + (want ? 1 : -1)) } }));
    try { const saved = await setVote(clubId, item.id, want); setLocal(current => ({ ...current, [item.id]: { my_vote: saved?.my_vote ?? want, votes: saved?.votes ?? item.votes + (want ? 1 : -1) } })); }
    catch { setLocal(current => { const rest = { ...current }; delete rest[item.id]; return rest; }); setError(SAVE_FAILED); }
  }
  async function remove(item) {
    setError("");
    try { await removeSuggestion(clubId, item.id); reload(); onChanged(); } catch { setError(SAVE_FAILED); }
  }
  async function close() {
    setBusy(true); setError("");
    try { const result = await closeVote(clubId); setChosen({ title: result.title, votes: result.votes }); setSheet(null); reload(); onChanged(); }
    catch { setError(SAVE_FAILED); }
    setBusy(false);
  }
  // One ⋯ beside the heading: Close the vote (owners and admins) and Remove for each book you may take off (your own suggestions; any, for owners and admins).
  const menu = [...(mod && items.length > 0 ? [{ id: "close", label: CLOSE_THE_VOTE, onSelect: () => setSheet("close") }] : []),
    ...items.filter(item => item.mine || mod).map(item => ({ id: `remove-${item.id}`, label: removeBookLabel(item.book.title), danger: true, onSelect: () => remove(item) }))];
  return <section aria-labelledby="bv-club-choose-h">
    <div className="bvb-shape-sechead"><h2 id="bv-club-choose-h" className="bvb-shape-h3">{CHOOSE_NEXT_BOOK}</h2>{menu.length > 0 && <Menu clear label="Options for the vote" items={menu} />}</div>
    {closes && items.length > 0 && <p className="bvb-shape-sub">{voteCloses(meetingShort(closes))}</p>}
    {chosen && <p className="bvb-shape-sub" role="status">{chosenLine(chosen.title, chosen.votes)}</p>}
    {items.length > 0 && <ListRows>{items.map(item => <ListRow key={item.id} lead={<Cover book={{ title: item.book.title, cover_image_url: item.book.cover_image_url, authors: [] }} size="xs" />} title={item.book.title}
      detail={[authorOf(item.book), votesOf(item.votes)].filter(Boolean).join(" · ")}
      action={<Button kind={item.my_vote ? "secondary" : "text"} size="compact" aria-pressed={item.my_vote} aria-label={`${item.my_vote ? VOTED : VOTE}: ${item.book.title}`} onClick={() => vote(item)}>{item.my_vote ? VOTED : VOTE}</Button>} />)}</ListRows>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
    <div className="bvb-stack"><Button kind="text" onClick={() => setSheet("suggest")}>{SUGGEST_A_BOOK}</Button></div>
    {sheet === "suggest" && <AddBookSheet open suggest onClose={() => setSheet(null)} clubId={clubId} onAdded={() => { setSheet(null); setChosen(null); reload(); onChanged(); }} />}
    {sheet === "close" && <ConfirmSheet title={CLOSE_THE_VOTE} confirmLabel={CLOSE_THE_VOTE} cancelLabel={CANCEL} pending={busy} error={error} onClose={() => { setSheet(null); setError(""); }} onConfirm={close} />}
  </section>;
}
