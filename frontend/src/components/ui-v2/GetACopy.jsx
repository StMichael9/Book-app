import { ExternalLink } from "lucide-react";
import { bookshopAffiliateUrl } from "../../api/affiliate.js";
import { trackEvent } from "./events.js";

// Its own module (no app imports) so the club page can use it without pulling primitives.jsx into a cycle.
// `disclosure={false}`: the caller shows the commission line once for the whole row.
export function GetACopy({ book, disclosure = true, placement = "want_card" }) {
  const url = bookshopAffiliateUrl(book);
  return url ? <p className="bv-get-copy-quiet"><a href={url} target="_blank" rel="noopener noreferrer sponsored" onClick={() => trackEvent("get_copy_click", { placement })} aria-label={`Get a copy of ${book.title}, opens Bookshop.org in a new tab`}>Get a copy <ExternalLink aria-hidden="true" /></a>{disclosure && <small>Bookvane may earn a small commission, at no cost to you.</small>}</p> : null;
}
