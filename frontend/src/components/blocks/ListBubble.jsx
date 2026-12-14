import { useState } from "react";
import { Link } from "react-router-dom";
import { Lock, Plus } from "lucide-react";
import { coverSrc } from "../../api/coverUrl.js";
import { bookCloth } from "../profile/shelfData.js";

// A tiny cover: its bookcloth first, the artwork fading in over it.
function Mini({ id, url }) {
  const [loaded, setLoaded] = useState(false);
  return <span className="bvb-mini" style={{ "--bvb-mini-cloth": bookCloth(id) }} aria-hidden="true">
    {url && <img src={coverSrc(url, "small")} alt="" loading="lazy" decoding="async" className={loaded ? "is-loaded" : ""} onLoad={() => setLoaded(true)} onError={event => { event.currentTarget.hidden = true; }} />}</span>;
}

// A list as a circle (new piece, 13 Dec 2026): a sheet disc with a line ring holding the list's first three covers, fanned. The name sits
// underneath and wraps to two lines, never "…". `previews` are [{ id, cover_image_url }]. Owner only: a small lock on a private list.
export function ListBubble({ list, to, linkProps, locked = false }) {
  const minis = (list.previews || []).slice(0, 3);
  return <li><Link className="bvb-bubble" to={to} {...linkProps}>
    <span className="bvb-bubble-disc" aria-hidden="true">{minis.map(book => <Mini key={book.id} id={book.id} url={book.cover_image_url} />)}
      {locked && <span className="bvb-bubble-lock"><Lock /></span>}</span>
    <span className="bvb-bubble-name">{list.name}</span></Link></li>;
}

// The owner's last circle: a plus, named "New". It opens the New list sheet.
export function NewBubble({ onClick }) {
  return <li><button type="button" className="bvb-bubble" onClick={onClick}>
    <span className="bvb-bubble-disc bvb-bubble-disc--new" aria-hidden="true"><Plus /></span><span className="bvb-bubble-name">New</span></button></li>;
}

export function BubbleRow({ label, children }) {
  return <ul className="bvb-bubbles" aria-label={label}>{children}</ul>;
}
