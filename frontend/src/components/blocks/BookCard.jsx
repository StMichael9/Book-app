import { Link, useNavigate } from "react-router-dom";
import { authorLabel } from "../ui-v2/data.js";
import { coverTransition } from "../ui-v2/coverTransition.js";
import { Cover, CoverMark } from "./Cover.jsx";

// The progress is the book's fore-edge: fine page lines, the part read inked.
// Optional: `ticks` (percentages, one per day read, no labels) and `readTo` (the club's read-to mark, in rust).
export function BookEdge({ value, label, ticks = [], readTo }) {
  const percent = Math.max(0, Math.min(100, Math.round(value)));
  return <div className="bvb-edge" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={label}><span style={{ width: `${percent}%` }} />
    {ticks.map(tick => <i key={tick} style={{ left: `${tick}%` }} />)}{readTo != null && <em style={{ left: `${readTo}%` }} />}</div>;
}

// Block 2. Tile: cover, title (2 lines), author (1 line), an optional meta line and at most one action. Wide: a surface for Reading now,
// with the fore-edge and one action. With no action, the cover and the title both open the book; with an action, only the title does.
// Optional: `note` is one line between the author and the fore-edge (a club's "With …"), `authors` replaces the plain author line (author links),
// `state` rides along with the link (router state), and `linkProps` adds router state and an onClick to the book's links. A tile shows `progress` too.
export function BookCard({ book, kind = "tile", compact = false, to, action, meta, progress, mark, rank, priority = false, note, authors, state, linkProps, coverMotion = false }) {
  const navigate = useNavigate();
  const wide = kind === "wide", size = wide || compact ? "s" : "m";
  // A tile with a save mark still opens the book from its cover: the link holds the cover, and the mark is its own button beside it, never inside the link.
  const coverLinks = to && !action, markBeside = coverLinks && mark;
  // `coverMotion` (Discover): the tapped cover travels to its place on the book page (coverTransition, approved 6 Dec).
  const links = coverMotion && to ? { ...linkProps, onClick: event => { linkProps?.onClick?.(event); coverTransition(event, navigate, to, state); } } : linkProps;
  const cover = <Cover book={book} size={size} priority={priority} mark={mark} markOutside={markBeside} />;
  const heading = <h3 className="bvb-card-title">{rank != null && <span className="bv-sr-only">{rank}. </span>}{to ? <Link to={to} state={state} {...links}>{book.title}</Link> : book.title}</h3>;
  // A rank (Up next) sits beside the title, never over the cover, so it cannot cover the jacket's text.
  const title = rank != null ? <div className="bvb-card-titlerow"><span className="bvb-rank" aria-hidden="true">{rank}</span>{heading}</div> : heading;
  const author = <p className="bvb-card-author">{authors ?? authorLabel(book)}</p>;
  const lines = <>{meta && <p className="bvb-card-meta">{meta}</p>}{action && <div className="bvb-card-action">{action}</div>}</>;
  const coverLink = coverLinks && <Link className="bvb-card-cover" to={to} state={state} tabIndex={-1} aria-label={`Open ${book.title}`} {...links}>{cover}</Link>;
  const coverNode = markBeside ? <div className="bvb-card-coverwrap">{coverLink}<CoverMark book={book} mark={mark} /></div> : coverLinks ? coverLink : cover;
  if (wide) return <article className="bvb-card bvb-card--wide">{coverNode}<div className="bvb-card-body">{title}{author}{note}{progress && <BookEdge {...progress} />}{lines}</div></article>;
  return <article className={`bvb-card bvb-card--tile${compact ? " bvb-card--compact" : ""}`}>{coverNode}{title}{author}{note}{progress && <BookEdge {...progress} />}{lines}</article>;
}
