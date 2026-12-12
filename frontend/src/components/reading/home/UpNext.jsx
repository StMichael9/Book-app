import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { putUpNext } from "../../../api/home.js";
import { useReadingCommand } from "../../../hooks/useReadingCommand.js";
import { BookCard, Button, ButtonLink, Chip, ChipRow, Cover, Empty, ListRow, ListRows, Loading, Menu, Sheet } from "../../blocks/index.js";
import { useGenres } from "../../ui-v2/useGenres.js";
import AuthorLinks from "../../ui-v2/AuthorLinks.jsx";
import { ForYouShelf, useForYou } from "./ForYou.jsx";
import { shelfChips, usePicks } from "./shelfPicks.js";
import { CHIP_SHOWN, MAX_PINS, SHELF_SHOWN, cardFromPin, coverBook, startReading } from "./homeLogic.js";

const LOOKUP_FAILED = "We couldn’t look that up just now.";
const NO_MATCH = "Nothing on your shelf matches that.";

// One shelf tile: the BookCard everywhere. The list chip numbers its books and gives only the first a Start reading; the other chips open the book.
function Tile({ card, rank, start, onStart, pending, disabled }) {
  const action = start ? <Button kind="text" size="compact" disabled={disabled} aria-label={`Start reading ${card.title}`} onClick={() => onStart(card)}>{pending ? "Opening…" : "Start reading"}</Button> : undefined;
  return <li><BookCard book={coverBook(card)} to={`/my-books/${card.entry_id}`} rank={rank} action={action} authors={<AuthorLinks names={card.authors} ids={card.author_ids} />} /></li>;
}

// Edit pins: a Sheet of rows, each with a ⋯ for Move up, Move down and Unpin, and one "Done". Every change is saved at once.
function EditPins({ open, pins, pending, error, onMove, onUnpin, onDone, live }) {
  return <Sheet open={open} onClose={onDone} title="Up next" width="list" bare>
    <ListRows>{pins.map((pin, index) => {
      const items = [
        ...(index > 0 ? [{ id: "up", label: "Move up", onSelect: () => !pending && onMove(index, -1) }] : []),
        ...(index < pins.length - 1 ? [{ id: "down", label: "Move down", onSelect: () => !pending && onMove(index, 1) }] : []),
        { id: "unpin", label: "Unpin", onSelect: () => !pending && onUnpin(index) },
      ];
      return <ListRow key={pin.entry_id} lead={<Cover book={coverBook(pin)} size="xs" />} title={pin.title} detail={pin.authors.join(", ") || undefined} full
        action={<Menu clear label={`Options for ${pin.title}`} title={pin.title} items={items} />} />;
    })}</ListRows>
    {error && <p className="bv-home-error" role="alert">{error}</p>}
    <p className="bv-sr-only" role="status" ref={live} />
    <div className="bvb-sheet-actions"><Button kind="primary" onClick={onDone}>Done</Button></div>
  </Sheet>;
}

// One Up next shelf. Chips change what it shows: the reader's list (Pinned, or Suggested from the shelf), For you, and the shelf chips
// (Something short, Something I own, More {genre}, Waiting longest). The tiles are the same whatever the chip.
export default function UpNext({ pins, suggested, canEdit, readOnly, onPinsChanged, lent, shelf, oldest, exclude, arrive = "" }) {
  const go = useNavigate(), command = useReadingCommand("Up next couldn’t start that book. Please try again.");
  const edit = useReadingCommand("Up next couldn’t be updated. Your pins are unchanged.");
  const { labelOf: genreLabel } = useGenres();
  const forYou = useForYou(true);
  const [editing, setEditing] = useState(false), [pending, setPending] = useState(null), [chosen, setChosen] = useState(null);
  const live = useRef(null);
  const pinned = Array.isArray(pins) && pins.length > 0;
  const pinCards = pinned ? pins.map(cardFromPin) : [];
  // Pins come first and keep their rank; the rest of the row (six on a desktop) is filled from the suggestions, never repeating a pin.
  const fill = pinned ? (suggested || []).filter(card => !pins.some(pin => String(pin.entry_id) === String(card.entry_id))).slice(0, Math.max(0, SHELF_SHOWN - pinCards.length)) : [];
  const listCards = pinned ? [...pinCards, ...fill] : suggested;
  const excluded = useMemo(() => new Set(exclude), [exclude]);
  const shelfOnes = shelfChips(shelf, genreLabel, excluded);
  const forYouChip = !forYou.loading && forYou.data && (forYou.data.has_preferences === false || forYou.data.items?.length > 0);
  const chips = [
    ...(listCards.length ? [{ key: "list", text: pinned ? "Pinned" : "Suggested" }] : []),
    ...(forYouChip ? [{ key: "foryou", text: "For you" }] : []),
    ...shelfOnes,
  ];
  const activeKey = chips.some(chip => chip.key === chosen) ? chosen : chips[0]?.key ?? null;
  const shelfChip = shelfOnes.find(chip => chip.key === activeKey) || null;
  const { picks, loading, failed, retry } = usePicks(shelfChip, oldest);
  // Nothing at all until there is something to show: no heading and no row of blank covers. The For you chip joins when its books arrive.
  if (!chips.length) return null;

  function start(card) {
    setPending(card.entry_id);
    command.run(() => startReading(card.entry_id), () => go(`/my-books/${card.entry_id}`));
  }
  function save(next, announce) {
    edit.run(() => putUpNext(next.map(card => card.entry_id)), result => { onPinsChanged(result); if (live.current) live.current.textContent = announce; });
  }
  const move = (index, step) => { const next = [...pins]; [next[index], next[index + step]] = [next[index + step], next[index]]; save(next, `${pins[index].title} moved ${step < 0 ? "up" : "down"}`); };
  const unpin = index => save(pins.filter((_, at) => at !== index), `${pins[index].title} unpinned`);

  // Taken out of the fetched picks here, not in the request, so the list's books never cost another /me/library call. When the list already holds every
  // matching book (a small shelf), they are offered here anyway rather than "nothing matches".
  const outside = picks && excluded.size ? picks.filter(card => !excluded.has(card.entry_id)) : picks;
  const shown = (outside && !outside.length && picks.length ? picks : outside)?.slice(0, CHIP_SHOWN) || [];
  const helpLine = activeKey === "list" ? (pinned ? `Pinned by you · ${pins.length} of ${MAX_PINS}` : "Suggested from your shelf")
    : shelfChip && picks && !loading && !failed && shown.length ? `${shown.length} ${shown.length === 1 ? shelfChip.about.replace(/\bbooks\b/, "book") : shelfChip.about}` : null;

  let body;
  if (activeKey === "list") body = <ul className="bv-home-shelf">{listCards.map((card, index) =>
    <Tile key={card.entry_id} card={card} rank={index < pinCards.length || !pinned ? index + 1 : undefined} start={index === 0 && !lent?.has(card.entry_id)} onStart={start} pending={pending === card.entry_id} disabled={readOnly || command.pending} />)}</ul>;
  else if (activeKey === "foryou") body = forYou.data?.has_preferences === false
    ? <Empty title="Tell us what you like" action={<ButtonLink to="/welcome" kind="secondary" size="compact">Start</ButtonLink>}>Get better picks in under a minute.</Empty>
    : <ForYouShelf items={forYou.data.items} shown={CHIP_SHOWN} />;
  else if (picks === null) body = <Loading covers={4} />;
  else if (failed) body = <Empty error title={LOOKUP_FAILED} onRetry={retry}>Your books haven’t changed.</Empty>;
  else if (!shown.length) body = <Empty title={NO_MATCH} />;
  else body = <ul className={`bv-home-shelf${loading ? " is-busy" : ""}`}>{shown.map(card => <Tile key={card.entry_id} card={card} />)}</ul>;

  return <section className={`bv-home-section ${arrive}`.trim()} aria-labelledby="bv-up-next-title">
    <div className="bv-home-head"><h2 id="bv-up-next-title">Up next</h2>
      {activeKey === "list" && pinned && canEdit && !readOnly && <Button kind="text" onClick={() => setEditing(true)}>Edit</Button>}</div>
    <ChipRow label="What Up next shows">{chips.map(chip => <Chip key={chip.key} selected={activeKey === chip.key} onClick={() => setChosen(chip.key)}>{chip.text}</Chip>)}</ChipRow>
    <div className="bv-home-shelfbox" aria-live="polite" aria-busy={(shelfChip && loading) || undefined}>
      {body}
      {(helpLine || (shelfChip && loading)) && <p className="bv-home-help">{helpLine || " "}</p>}
    </div>
    {command.error && <p className="bv-home-error" role="alert">{command.error}</p>}
    {pinned && <EditPins open={editing} pins={pins.map(cardFromPin)} pending={edit.pending} error={edit.error} onMove={move} onUnpin={unpin} onDone={() => setEditing(false)} live={live} />}
  </section>;
}
