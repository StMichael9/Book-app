import { useState } from "react";
import { Link } from "react-router-dom";
import { hideNudge, nudgeHidden } from "../../../api/onboardingNudge.js";
import { getForYou } from "../../../api/taste.js";
import { useAuth } from "../../../hooks/AuthContext.jsx";
import { useHasGenrePreferences } from "../../onboarding/useGenrePreferences.js";
import { useRequest } from "../../ui-v2/data.js";
import { BookCover, ClothBlank } from "../../ui-v2/primitives.jsx";
import "../../../styles/ui-v2/for-you.css";


// "taste" and "popular" carry no line: their wording isn't approved.
function reasonLine(reason) {
  if (reason?.kind === "genre" && reason.tag?.label) return `Because you like ${reason.tag.label.toLowerCase()}`;
  if (reason?.kind === "author" && reason.author?.name) return `More by ${reason.author.name}`;
  return null;
}

// One quiet nudge for a reader with no genre choices who hasn't dismissed it. With storage blocked, × hides it for this visit only.
export function OnboardingNudge() {
  const has = useHasGenrePreferences();
  const [gone, setGone] = useState(nudgeHidden);
  if (has !== false || gone) return null;
  return <section className="bv-nudge" aria-label="Tell us what you like">
    <p><strong>Tell us what you like</strong><span>Get better picks in under a minute.</span></p>
    <Link className="bv-button bv-button--primary" to="/welcome">Start</Link>
    <button type="button" className="bv-nudge-close" aria-label="Hide this" onClick={() => { hideNudge(); setGone(true); }}>×</button>
  </section>;
}

// The For you strip: only when the reader has preferences and there are books; quiet on loading error.
export function ForYouRow() {
  const auth = useAuth();
  const request = useRequest(() => getForYou(20), `for-you:${auth.sessionGeneration}`);
  if (request.error || (!request.loading && (!request.data?.has_preferences || !request.data.items?.length))) return null;
  return <section className="bv-for-you" aria-labelledby="bv-for-you-title">
    <h2 id="bv-for-you-title">For you</h2>
    <ul className="bv-for-you-strip">{request.loading ? Array.from({ length: 5 }, (_, index) => <li key={index} className="bv-for-you-card" aria-hidden="true"><div className="bv-cover bv-cover--loading" style={{ aspectRatio: "2 / 3" }}><ClothBlank index={index} /></div></li>)
      : request.data.items.map(({ book, reason }) => {
        const line = reasonLine(reason);
        return <li key={book.id} className="bv-for-you-card"><Link to={`/book/${book.id}`}>
          <BookCover book={{ ...book, cover_image_url: book.cover_image_url ?? book.cover_url }} size="small" decorative />
          <h3>{book.title}</h3>{line && <p className="bv-for-you-why">{line}</p>}
        </Link></li>;
      })}</ul>
  </section>;
}
