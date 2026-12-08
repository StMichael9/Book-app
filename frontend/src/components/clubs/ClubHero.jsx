import { ChevronLeft } from "lucide-react";
import { AvatarStack, ButtonLink, Cover, Menu } from "../blocks/index.js";
import "../../styles/ui-v2/shapes.css";

// The club hero: the bar (a back text button and the ⋯ menu), the club-colour wash, a fan of up to three covers (the current book first), the
// name in Caslon page size and the avatar stack with the member count. Used by the club page and the join page.
export default function ClubHero({ name, colour, back = "/clubs", backLabel = "Clubs", menu, bar = true, covers = [], people = [], total, countText, children }) {
  return <div className="bvb-book-hero" style={{ "--bvb-wash": colour }}>
    {bar && <div className="bvb-shape-bar"><ButtonLink kind="text" to={back} className="bvb-shape-back"><ChevronLeft aria-hidden="true" />{backLabel}</ButtonLink>{menu && menu.items.length > 0 && <Menu label={menu.label} items={menu.items} />}</div>}
    <div className="bvb-club-id">
      {covers.length > 0 && <div className="bvb-fan" aria-hidden="true">{covers.slice(0, 3).map((book, index) => <Cover key={`${book.title}-${index}`} book={book} size="s" className={`bvb-fan-${index}`} />)}</div>}
      <h1 className="bvb-shape-title">{name}</h1>
      <div className="bvb-stack">{people.length > 0 && <AvatarStack people={people} total={total} />}{countText && <span className="bvb-shape-sub">{countText}</span>}</div>
      {children}
    </div>
  </div>;
}
