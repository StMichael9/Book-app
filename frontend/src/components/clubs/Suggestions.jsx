import { useState } from "react";
import { closeVote, getSuggestions, removeSuggestion, setVote } from "../../api/clubs.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useRequest } from "../ui-v2/data.js";
import { Button, Cover, ListRow, ListRows, Menu } from "../blocks/index.js";
import { AddBookSheet, ConfirmSheet } from "./ClubSheets.jsx";
import { meetingShort } from "./clubFormat.js";
import { CANCEL, CHOOSE_NEXT_BOOK, CLOSE_THE_VOTE, REMOVE, SUGGEST_A_BOOK, VOTE, VOTED, chosenLine, voteCloses, votesOf } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";
const authorOf = book => { const first = book?.authors?.[0]; return typeof first === "string" ? first : first?.name || ""; };

// Choose the next book: members suggest books and vote (a toggle, as many as they like); owners and admins close the vote, and the top book becomes
// Up next. If the club can't be asked, the card simply isn't there.
export default function Suggestions({ clubId, mod, closes = null, onChanged }) {
  const auth = useAuth();
  const [version, setVersion] = useState(0), [sheet, setSheet] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [chosen, setChosen] = useState(null), [local, setLocal] = useState({});
  const request = useRequest(() => getSuggestions(clubId), `club-suggestions:${clubId}:${auth.sessionGeneration}:${version}`);
  if (request.error || (!request.data && !chosen)) return null;
  const items = (request.data?.items || []).map(item => (local[item.id] ? { ...item, ...local[item.id] } : item));
  const reload = () => { setLocal({}); setVersion(value => value + 1); };
  async function vote(item) {
    const want = !item.my_vote;
    setError(""); setLocal(current => ({ ...current, [item.id]: { my_vote: want, votes: Math.max(0, item.votes + (want ? 1 : -1)) } }));
    try { const saved = await setVote(clubId, item.id, want); setLocal(current => ({ ...current, [item.id]: { my_vote: saved?.my_vote ?? want, votes: saved?.votes ?? item.votes + (want ? 1 : -1) } })); }
    catch { setLocal(current => { const rest = { ...current }; delete rest[item.id]; return rest; }); setError(SAVE_FAILED); }
  }
  async function remove(item) {
    setError("");
    try { await removeSuggestion(clubId, item.id); reload(); } catch { setError(SAVE_FAILED); }
  }
  async function close() {
    setBusy(true); setError("");
    try { const result = await closeVote(clubId); setChosen({ title: result.title, votes: result.votes }); setSheet(null); reload(); onChanged(); }
    catch { setError(SAVE_FAILED); }
    setBusy(false);
  }
  return <section aria-labelledby="bv-club-choose-h">
    <h2 id="bv-club-choose-h" className="bvb-shape-h3 bvb-shape-sechead">{CHOOSE_NEXT_BOOK}</h2>
    {closes && items.length > 0 && <p className="bvb-shape-sub">{voteCloses(meetingShort(closes))}</p>}
    {chosen && <p className="bvb-shape-sub" role="status">{chosenLine(chosen.title, chosen.votes)}</p>}
    {items.length > 0 && <ListRows>{items.map(item => <ListRow key={item.id} lead={<Cover book={{ title: item.book.title, cover_image_url: item.book.cover_image_url, authors: [] }} size="xs" />} title={item.book.title}
      detail={[authorOf(item.book), votesOf(item.votes)].filter(Boolean).join(" · ")}
      action={<span className="bvb-stack"><Button kind={item.my_vote ? "secondary" : "text"} size="compact" aria-pressed={item.my_vote} aria-label={`${item.my_vote ? VOTED : VOTE}: ${item.book.title}`} onClick={() => vote(item)}>{item.my_vote ? VOTED : VOTE}</Button>
        {(item.mine || mod) && <Menu clear label={`Options for ${item.book.title}`} items={[{ id: "remove", label: REMOVE, danger: true, onSelect: () => remove(item) }]} />}</span>} />)}</ListRows>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
    <div className="bvb-stack"><Button kind="text" onClick={() => setSheet("suggest")}>{SUGGEST_A_BOOK}</Button>{mod && items.length > 0 && <Button kind="text" onClick={() => setSheet("close")}>{CLOSE_THE_VOTE}</Button>}</div>
    {sheet === "suggest" && <AddBookSheet open suggest onClose={() => setSheet(null)} clubId={clubId} onAdded={() => { setSheet(null); setChosen(null); reload(); }} />}
    {sheet === "close" && <ConfirmSheet title={CLOSE_THE_VOTE} confirmLabel={CLOSE_THE_VOTE} cancelLabel={CANCEL} pending={busy} error={error} onClose={() => { setSheet(null); setError(""); }} onConfirm={close} />}
  </section>;
}
