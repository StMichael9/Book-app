import { useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "./Avatar.jsx";
import { BookEdge } from "./BookCard.jsx";

// The shared fore-edge (a new form of BookEdge, approved by Michael on 8 Dec 2026): your read part in green, the club's target as the rust mark, and who
// is where above it. Up to 12 members who share their page show as avatars (24) at their page, and people whose avatars would touch stack (two, then
// "+n"). More than 12 become a density strip of bars from the server's summary (never every member), with only you marked. The edge has an aria-label;
// each avatar is named "{name}, {place}"; the strip is hidden from screen readers, because the line under the edge says what it means.
const GAP = 4;
const clamp = share => Math.max(0, Math.min(1, share));
// A stack shows two avatars, then a "+n" disc, each overlapping the one before by a quarter.
const stackWidth = (count, size) => size * (count === 1 ? 1 : count === 2 ? 1.75 : 2.5);

// Who stands where, by on-screen distance: avatars that would touch (centres within one avatar width and a gap of each other) merge into one stack. Your marker stays
// apart: anyone who would touch it joins the stack just before it (behind you) or just after it (ahead), so nothing ever sits under it. `width` is the lane's measured width.
function layout(people, mine, width, size) {
  const x = person => clamp(person.share) * width, sorted = [...people].sort((a, b) => a.share - b.share);
  let before = [], after = [], rest = sorted;
  if (mine) {
    const me = x(mine), mineLeft = me - size / 2, mineRight = me + size / 2;
    let edge = mineLeft - GAP; // the left edge of what already stands to the left of you
    const left = sorted.filter(person => x(person) <= me).reverse(), right = sorted.filter(person => x(person) > me);
    for (const person of left) { if (x(person) + size / 2 + GAP > edge) { before.unshift(person); edge = mineLeft - GAP - stackWidth(before.length, size); } else break; }
    edge = mineRight + GAP;
    for (const person of right) { if (x(person) - size / 2 - GAP < edge) { after.push(person); edge = mineRight + GAP + stackWidth(after.length, size); } else break; }
    rest = sorted.filter(person => !before.includes(person) && !after.includes(person));
  }
  const groups = [];
  for (const person of rest) {
    const group = groups.at(-1);
    if (group && x(person) - size / 2 < x(group[0]) - size / 2 + stackWidth(group.length, size) + GAP) group.push(person); else groups.push([person]);
  }
  return { before, after, groups };
}


const Named = ({ person, label }) => <span className="bvb-clubedge-who" role="img" aria-label={label}><Avatar size="s" name={person.name} colour={person.colour} /></span>;

export function ClubEdge({ label, title, value = 0, readTo, pageCount, mine, people = [], bins = null, nameOf }) {
  const dense = Array.isArray(bins) && bins.length > 0, top = dense ? Math.max(...bins, 1) : 1;
  const lane = useRef(null), [box, setBox] = useState({ width: 0, size: 24 });
  // The lane's width and the avatar size are measured, and the stacks are worked out again whenever the width changes.
  useLayoutEffect(() => {
    const node = lane.current;
    if (!node) return undefined;
    const measure = () => setBox({ width: node.clientWidth, size: parseFloat(getComputedStyle(node).getPropertyValue("--bv-avatar-s")) || 24 });
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    return () => observer?.disconnect();
  }, []);
  const { before, after, groups } = !dense && box.width ? layout(people, mine, box.width, box.size) : { before: [], after: [], groups: [] };
  const stack = (group, style, className = "") => <span key={`${className}${group[0].key ?? group[0].name}`} className={`bvb-clubedge-cluster bvb-avatars ${className}`} style={style}>
    {group.slice(0, 2).map(person => <Named key={person.key ?? person.name} person={person} label={nameOf(person)} />)}
    {group.length > 2 && <><span className="bvb-avatar bvb-avatar--s bvb-avatar--more" aria-hidden="true">+{group.length - 2}</span>{group.slice(2).map(person => <span key={person.key ?? person.name} className="bv-sr-only">{nameOf(person)}</span>)}</>}
  </span>;
  return <div className="bvb-clubedge" role="group" aria-label={label}>
    <div ref={lane} className="bvb-clubedge-lane">
      {groups.map(group => stack(group, { left: `${clamp(group[0].share) * 100}%` }))}
      {before.length > 0 && stack(before, { left: `${clamp(mine.share) * 100}%` }, "is-before-me")}
      {after.length > 0 && stack(after, { left: `${clamp(mine.share) * 100}%` }, "is-after-me")}
      {mine && <span className="bvb-clubedge-me" style={{ left: `${clamp(mine.share) * 100}%` }}><Named person={mine} label={nameOf(mine, true)} /></span>}
    </div>
    {dense && <div className="bvb-clubedge-hist" aria-hidden="true">{bins.map((count, index) => <i key={index} style={{ height: `${Math.max(count ? 8 : 4, Math.round(count / top * 100))}%` }} />)}</div>}
    <BookEdge value={clamp(value / 100) * 100} label={title} readTo={readTo} />
    {pageCount ? <div className="bvb-clubedge-ticks" aria-hidden="true"><span>p. 1</span><span>p. {pageCount}</span></div> : null}
  </div>;
}
