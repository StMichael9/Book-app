import { BookOpen } from "lucide-react";
import { avatarHex, avatarInk } from "../profile/avatarColours.js";
import { initialOf } from "./initialOf.js";
import { AVATAR_ICONS } from "../profile/avatarData.js";

// Block 10: round, the existing cloth disc with an initial or an icon. Sizes 24, 32, 40 and 72. Decorative: the name beside it says who.
const SIZE = { s: "s", m: "m", l: "l", xl: "xl", profile: "profile" };
export function Avatar({ name = "", colour = "green", icon: Icon, size = "l" }) {
  const background = avatarHex(colour);
  return <span className={`bvb-avatar bvb-avatar--${SIZE[size]}`} aria-hidden="true" style={{ "--bv-avatar-bg": background, "--bv-avatar-ink": avatarInk(background) }}>
    {Icon ? <Icon /> : (name.trim()[0] || "").toUpperCase()}</span>;
}

// A reader's own avatar from a profile payload: their icon or initial on their colour (the open book until they have either). `preview` swaps the icon and colour while editing.
export function PersonAvatar({ person, size = "l", preview }) {
  const icon = preview?.icon ?? person?.avatar_icon, colour = preview?.colour ?? person?.avatar_color;
  const Icon = AVATAR_ICONS.find(([key]) => key === icon)?.[2];
  const initial = initialOf(person);
  return <Avatar size={size} colour={colour || "green"} name={initial} icon={Icon || (initial ? undefined : BookOpen)} />;
}

// Up to four overlapping by a quarter with a paper ring, then a "+n" disc. The group says how many members there are.
export function AvatarStack({ people, total = people.length, max = 4, size = "m" }) {
  const shown = people.slice(0, max), rest = total - shown.length;
  return <span className="bvb-avatars" role="img" aria-label={`${total} ${total === 1 ? "member" : "members"}`}>
    {shown.map((person, index) => <Avatar key={index} size={size} name={person.name} colour={person.colour} />)}
    {rest > 0 && <span className={`bvb-avatar bvb-avatar--${size} bvb-avatar--more`} aria-hidden="true">+{rest}</span>}
  </span>;
}

// The profile's avatar with the reading-now ring: a conic ring of the six bookcloths and a paper gap. With something being read it is a button
// named "Reading now" (`onOpen`); otherwise there is no ring and no button, but the same space, so nothing moves.
export function AvatarRing({ person, reading = false, onOpen }) {
  const face = <PersonAvatar person={person} size="profile" />;
  if (!reading) return <span className="bvb-ring">{face}</span>;
  return <button type="button" className="bvb-ring is-on" aria-label="Reading now" onClick={onOpen}>{face}</button>;
}
