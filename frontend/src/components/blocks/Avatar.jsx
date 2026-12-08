import { avatarHex, avatarInk } from "../profile/avatarColours.js";

// Block 10: round, the existing cloth disc with an initial or an icon. Sizes 24, 32, 40 and 72. Decorative: the name beside it says who.
const SIZE = { s: "s", m: "m", l: "l", xl: "xl" };
export function Avatar({ name = "", colour = "green", icon: Icon, size = "l" }) {
  const background = avatarHex(colour);
  return <span className={`bvb-avatar bvb-avatar--${SIZE[size]}`} aria-hidden="true" style={{ "--bv-avatar-bg": background, "--bv-avatar-ink": avatarInk(background) }}>
    {Icon ? <Icon /> : (name.trim()[0] || "").toUpperCase()}</span>;
}

// Up to four overlapping by a quarter with a paper ring, then a "+n" disc. The group says how many members there are.
export function AvatarStack({ people, total = people.length, max = 4, size = "m" }) {
  const shown = people.slice(0, max), rest = total - shown.length;
  return <span className="bvb-avatars" role="img" aria-label={`${total} ${total === 1 ? "member" : "members"}`}>
    {shown.map((person, index) => <Avatar key={index} size={size} name={person.name} colour={person.colour} />)}
    {rest > 0 && <span className={`bvb-avatar bvb-avatar--${size} bvb-avatar--more`} aria-hidden="true">+{rest}</span>}
  </span>;
}
