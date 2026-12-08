import { useEffect, useRef, useState } from "react";
import { getLibraryPage } from "../../../api/reading.js";
import { cardFromEntry, startable } from "./homeLogic.js";

// The books behind Up next's shelf chips ("Something short", "Something I own", "More {genre}", "Waiting longest"): which chips show, and what each one asks of /me/library.

// On a shelf this small the whole shelf is already in hand, so a chip whose books are the same as an earlier chip's is dropped.
// The books for each pill are worked out from that one library response (no extra requests). "More <subject>" can't be told
// from the shelf alone, so it is always kept.
const SMALL_SHELF = 30;
const SHORT_PAGES = 250;
export function foldSameBooks(pills, shelf, excluded) {
  const items = shelf?.items, all = shelf?.counts?.all;
  if (!Array.isArray(items) || !Number.isFinite(all) || all > SMALL_SHELF || items.length < all) return pills;
  const open = items.filter(entry => startable(entry) && (entry.is_owned || entry.is_wanted));
  // Books already shown in Up next are not offered again, so a pill left with nothing is dropped.
  const left = open.filter(entry => !excluded.has(entry.id));
  const idsFor = {
    short: left.filter(entry => entry.book?.page_count > 0 && entry.book.page_count < SHORT_PAGES),
    owned: left.filter(entry => entry.is_owned),
    waiting: left,
  };
  const seen = new Set();
  return pills.filter(pill => {
    const books = idsFor[pill.key];
    if (!books) return true;
    if (!books.length) return false;
    const key = books.map(entry => entry.id).sort((x, y) => x - y).join(",");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// What each pill asks of /me/library. Books come from Want to read and from what you own, so most pills ask twice and merge.
export function pillsFor(shelf, genreLabel) {
  const counts = shelf?.counts || {}, facets = shelf?.facets || {};
  const shortCount = (facets.length || []).find(item => item.value === "short")?.count || 0;
  const topFacet = (facets.subject || [])[0], topLabel = topFacet ? genreLabel(topFacet.label) : null, top = topLabel ? { ...topFacet, label: topLabel } : null;
  return [
    { key: "short", text: "Something short", enabled: shortCount > 0, filters: { length: "short" }, from: ["want", "owned"], about: "short books you own or want · under 250 pages" },
    { key: "owned", text: "Something I own", enabled: (counts.owned || 0) > 0, filters: {}, from: ["owned"], about: "books you own and haven’t started" },
    ...(top ? [{ key: "subject", text: `More ${top.label}`, enabled: top.count > 0, filters: { subject: String(top.value) }, from: ["want", "owned"], about: `${top.label} you own or want` }] : []),
    { key: "waiting", text: "Waiting longest", enabled: (counts.want || 0) + (counts.owned || 0) > 0, filters: {}, from: ["want", "owned"], about: "books you’ve been waiting longest to read", oldest: true },
  ];
}

const pagesFor = (pill, sort) => Promise.all(pill.from.map(source => getLibraryPage({ facet: source === "want" ? "want" : "all", ...(source === "owned" ? { owned: "true" } : {}), sort, limit: "100", ...pill.filters })));

async function fetchPicks(pill, oldest) {
  let lists, flip = false;
  if (pill.oldest) {
    // The server can sort oldest first; until it can, the newest 100 are read from the other end.
    try { lists = await pagesFor(pill, "added_oldest"); } catch { lists = await pagesFor(pill, "added"); flip = true; }
  } else lists = await pagesFor(pill, "added");
  const seen = new Set(), merged = [];
  for (const entry of lists.flatMap(page => page.items)) if (!seen.has(entry.id) && startable(entry)) { seen.add(entry.id); merged.push(entry); }
  const cards = (flip ? merged.reverse() : merged).map(cardFromEntry);
  // The oldest saved book on the shelf (from the reading-life figures) is always the first pick for "Waiting longest".
  if (pill.oldest && oldest?.entry_id) {
    const first = { entry_id: oldest.entry_id, book_id: oldest.book_id ?? null, title: oldest.title, authors: [], cover_url: oldest.cover_url || null, owned: false, want: true, page_count: null, label: "Want to read" };
    const known = cards.find(card => card.entry_id === first.entry_id);
    return [known || first, ...cards.filter(card => card.entry_id !== first.entry_id)];
  }
  return cards;
}


// The enabled chips, with the small-shelf de-duplication; `excluded` is the entry ids Up next's own list is showing.
export function shelfChips(shelf, genreLabel, excluded) {
  return foldSameBooks(pillsFor(shelf, genreLabel).filter(chip => chip.enabled), shelf, excluded);
}

// The picks behind one chip. While a different chip loads, the previous picks stay (the shelf dims them), so the page never collapses and grows back.
// Only what the chip asks for decides whether to fetch again: the chip object is rebuilt when the genre names arrive.
export function usePicks(chip, oldest) {
  const ask = chip ? JSON.stringify({ filters: chip.filters, from: chip.from, oldest: Boolean(chip.oldest) }) : null;
  // Only "Waiting longest" uses the oldest-waiting figure, so a late stats answer must not refetch the other chips.
  const oldestUsed = chip?.oldest ? oldest : null;
  const [state, setState] = useState({ ask: null, picks: null, failed: false }), [round, setRound] = useState(0), token = useRef(0);
  useEffect(() => {
    if (!ask) return undefined;
    const mine = ++token.current;
    fetchPicks(JSON.parse(ask), oldestUsed).then(cards => { if (mine === token.current) setState({ ask, picks: cards, failed: false }); }, () => { if (mine === token.current) setState({ ask, picks: [], failed: true }); });
    return () => { token.current += 1; };
  }, [ask, oldestUsed, round]);
  return { picks: state.picks, loading: Boolean(ask) && state.ask !== ask, failed: Boolean(ask) && state.ask === ask && state.failed, retry: () => { setState(value => ({ ...value, ask: null })); setRound(value => value + 1); } };
}
