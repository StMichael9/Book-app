import { Bookmark } from "lucide-react";
import { BookCover } from "../ui-v2/primitives.jsx";
import { Button } from "./Button.jsx";

// Block 1: the shared BookCover in a 2:3 frame at one of four sizes. The cloth jacket paints first and the artwork reveals over it
// (BookCover already does this); the optional save mark is an Icon button at the bottom right.
const IMAGE = { xs: "small", s: "small", m: "medium", l: "large" };

export function Cover({ book, size = "m", priority = false, mark, rank, className = "" }) {
  return <div className={`bvb-cover bvb-cover--${size} ${className}`}>
    <BookCover book={book} size={IMAGE[size]} priority={priority} decorative />
    {rank != null && <span className="bvb-rank" aria-hidden="true">{rank}</span>}
    {mark && <Button kind="icon" className="bvb-mark" aria-pressed={Boolean(mark.pressed)} aria-label={`Want to read: ${book.title}`} onClick={mark.onToggle}><Bookmark aria-hidden="true" /></Button>}
  </div>;
}
