import { Avatar } from "./Avatar.jsx";
import { BookEdge } from "./BookCard.jsx";

// The shared fore-edge (a new form of BookEdge, approved by Michael on 8 Dec 2026): your read part in green, the club's target as the rust mark, and who
// is where above it. Up to 12 members who share their page show as avatars (24) at their page, and people within 10 pages of each other stack (two, then
// "+n"). More than 12 become a density strip of bars from the server's summary (never every member), with only you marked. The edge has an aria-label;
// each avatar is named "{name}, {place}"; the strip is hidden from screen readers, because the line under the edge says what it means.
const CLOSE = 10;
const clamp = share => Math.max(0, Math.min(1, share));

// People sorted by place, grouped while each is within 10 pages of the first in the group.
function clusters(people, pageCount) {
  const reach = CLOSE / (pageCount || 250), sorted = [...people].sort((a, b) => a.share - b.share), groups = [];
  for (const person of sorted) { const group = groups.at(-1); if (group && person.share - group[0].share <= reach) group.push(person); else groups.push([person]); }
  return groups;
}

const Named = ({ person, label }) => <span className="bvb-clubedge-who" role="img" aria-label={label}><Avatar size="s" name={person.name} colour={person.colour} /></span>;

// People within 10 pages of you join one stack that sits just before your marker, never under it; your marker is never part of a cluster.
export function ClubEdge({ label, title, value = 0, readTo, pageCount, mine, people = [], bins = null, nameOf }) {
  const dense = Array.isArray(bins) && bins.length > 0, top = dense ? Math.max(...bins, 1) : 1;
  const reach = CLOSE / (pageCount || 250), near = mine && !dense ? people.filter(person => Math.abs(person.share - mine.share) <= reach) : [], apart = near.length ? people.filter(person => !near.includes(person)) : people;
  const stack = (group, style, className = "") => <span key={`${className}${group[0].key ?? group[0].name}`} className={`bvb-clubedge-cluster bvb-avatars ${className}`} style={style}>
    {group.slice(0, 2).map(person => <Named key={person.key ?? person.name} person={person} label={nameOf(person)} />)}
    {group.length > 2 && <><span className="bvb-avatar bvb-avatar--s bvb-avatar--more" aria-hidden="true">+{group.length - 2}</span>{group.slice(2).map(person => <span key={person.key ?? person.name} className="bv-sr-only">{nameOf(person)}</span>)}</>}
  </span>;
  return <div className="bvb-clubedge" role="group" aria-label={label}>
    <div className="bvb-clubedge-lane">
      {!dense && clusters(apart, pageCount).map(group => stack(group, { left: `${clamp(group[0].share) * 100}%` }))}
      {near.length > 0 && stack(near.sort((a, b) => a.share - b.share), { left: `${clamp(mine.share) * 100}%` }, "is-before-me")}
      {mine && <span className="bvb-clubedge-me" style={{ left: `${clamp(mine.share) * 100}%` }}><Named person={mine} label={nameOf(mine, true)} /></span>}
    </div>
    {dense && <div className="bvb-clubedge-hist" aria-hidden="true">{bins.map((count, index) => <i key={index} style={{ height: `${Math.max(count ? 8 : 4, Math.round(count / top * 100))}%` }} />)}</div>}
    <BookEdge value={clamp(value / 100) * 100} label={title} readTo={readTo} />
    {pageCount ? <div className="bvb-clubedge-ticks" aria-hidden="true"><span>p. 1</span><span>p. {pageCount}</span></div> : null}
  </div>;
}
