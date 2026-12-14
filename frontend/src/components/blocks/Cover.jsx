import { Bookmark } from "lucide-react";
import { BookCover } from "../ui-v2/primitives.jsx";
import { Button } from "./Button.jsx";

// Block 1: the shared BookCover in a 2:3 frame at one of four sizes. The cloth jacket paints first and the artwork reveals over it
// (BookCover already does this); the optional save mark is an Icon button at the bottom right.
const IMAGE = { xs: "small", s: "small", m: "medium", l: "large" };

// `mark.describedBy` names an element that explains the mark (Discover's one hidden note).
export function CoverMark({ book, mark }) {
  return <Button kind="icon" className="bvb-mark" data-shelf="want" aria-pressed={Boolean(mark.pressed)} aria-label={`Want to read: ${book.title}`} aria-describedby={mark.describedBy || undefined} onClick={mark.onToggle}><Bookmark aria-hidden="true" /></Button>;
}

// `markOutside` leaves the mark to the caller, so a link around the cover never holds a button.
export function Cover({ book, size = "m", priority = false, mark, markOutside = false, className = "" }) {
  return <div className={`bvb-cover bvb-cover--${size} ${className}`}>
    <BookCover book={book} size={IMAGE[size]} priority={priority} decorative />
    {mark && !markOutside && <CoverMark book={book} mark={mark} />}
  </div>;
}
