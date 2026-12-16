import { useProfile } from "../profile/profileState.js";
import { plansLive } from "./plansLive.js";
import { TERMS, TERMS_UPDATED } from "./termsCopy.js";
import { CONTENTS, TERMS_OF_SERVICE, lastUpdated } from "./pricingCopy.js";
import "../../styles/ui-v2/billing.css";

// Terms of Service (approved by Michael, 16 Dec; a lawyer reads it before go-live). A Contents list (sticky beside the text on desktop, a
// card at the top on a phone), about 68 characters a line, no summary box. Off for readers until go-live, like the Plans page.
export default function TermsPage({ notFound = null }) {
  const account = useProfile();
  if (!plansLive(account?.profile)) return account?.loading ? null : notFound;
  return <section className="bv-container"><div className="bvb-terms">
    <nav className="bvb-terms-toc" aria-labelledby="bv-terms-contents"><p id="bv-terms-contents">{CONTENTS}</p>
      <ol>{TERMS.map(([title], index) => <li key={title}><a href={`#terms-${index + 1}`}>{title}</a></li>)}</ol></nav>
    <article className="bvb-terms-doc"><h1>{TERMS_OF_SERVICE}</h1><p className="bvb-terms-upd">{lastUpdated(TERMS_UPDATED)}</p>
      {/* Static, trusted copy (termsCopy.js): our own approved words, never user input. */}
      {TERMS.map(([title, html], index) => <section key={title} id={`terms-${index + 1}`} aria-labelledby={`terms-h-${index + 1}`}>
        <h2 id={`terms-h-${index + 1}`}>{index + 1}. {title}</h2><div dangerouslySetInnerHTML={{ __html: html }} /></section>)}
    </article>
  </div></section>;
}
