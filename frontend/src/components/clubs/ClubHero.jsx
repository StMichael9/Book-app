import { ChevronLeft } from "lucide-react";
import { AvatarStack, ButtonLink, Cover, Menu } from "../blocks/index.js";
import "../../styles/ui-v2/shapes.css";

// The club hero over the club's own colour: the bar (‹ Clubs on the left, the page's ⋯ on the right), then the club line: the name in Caslon on its own
// line, with the avatar stack and the member count under it. `children` sit inside the wash (on phones, the book being read). The join page passes a
// fan of covers instead and has no bar.
export default function ClubHero({ name, colour, back = "/clubs", noBack = false, lead = null, backLabel = "Clubs", menu, bar = true, covers = [], people = [], total, countText, children }) {
  const fan = covers.length > 0;
  return <div className="bvb-book-hero bvb-club-hero" style={{ "--bvb-wash": colour }}>
    {bar && <div className="bvb-shape-bar">{lead || (!noBack && <ButtonLink kind="text" to={back} className="bvb-shape-back"><ChevronLeft aria-hidden="true" />{backLabel}</ButtonLink>)}{menu && menu.items.length > 0 && <Menu label={menu.label} items={menu.items} />}</div>}
    <div className={fan ? "bvb-club-id" : "bvb-club-line"}>
      {fan && <div className="bvb-fan" aria-hidden="true">{covers.slice(0, 3).map((book, index) => <Cover key={`${book.title}-${index}`} book={book} size="s" className={`bvb-fan-${index}`} />)}</div>}
      <h1 className="bvb-shape-title bvb-club-name">{name}</h1>
      <div className="bvb-stack">{people.length > 0 && <AvatarStack people={people} total={total} size="s" />}{countText && <span className="bvb-shape-sub">{countText}</span>}</div>
      {fan && children}
    </div>
    {!fan && children}
  </div>;
}
