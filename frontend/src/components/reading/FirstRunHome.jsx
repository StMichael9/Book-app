import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, ScanBarcode, Search, Sparkles } from "lucide-react";
import { getBooks } from "../../api/books.js";
import { getForYou } from "../../api/taste.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { Button, ButtonLink, Empty, ListRow, ListRows, RowIcon } from "../blocks/index.js";
import { catalogueResponse, firstImpressionOrder, useRequest } from "../ui-v2/data.js";
import { useHasGenrePreferences } from "../onboarding/useGenrePreferences.js";
import { useScan } from "../ui-v2/scanKit.js";
import { useArrival } from "./home/useArrival.js";
import { useNarrow } from "./home/homeLogic.js";
import { SaveMarkTiles } from "./home/ForYou.jsx";
import HomeBand from "./home/HomeBand.jsx";
import "../../styles/ui-v2/home.css";

const PICKS = 12, HIDDEN_KEY = "bv-start-hidden";
const readHidden = () => { try { return localStorage.getItem(HIDDEN_KEY) !== null; } catch { return false; } };

// Start your shelf: the ways to fill a first shelf, as one card of rows. Scan is for phones with a camera; Import shows only when import is on;
// "Tell us what you like" only while no genres are chosen.
function StartShelf({ narrow }) {
  const library = useUserBooks(), navigate = useNavigate();
  const [hidden, setHidden] = useState(readHidden), { openScan } = useScan();
  const noGenres = useHasGenrePreferences() === false;
  const canScan = narrow && Boolean(navigator.mediaDevices?.getUserMedia);
  if (hidden) return null;
  const hide = () => { try { localStorage.setItem(HIDDEN_KEY, "1"); } catch { /* the choice just won't be kept */ } setHidden(true); };
  // The header search is on wider screens only; a phone opens Discover with its search field focused.
  const search = () => {
    const field = !narrow && document.querySelector(".bv-header-search input");
    if (field) field.focus(); else navigate("/browse", { state: { focusSearch: true } });
  };
  return <section className="bv-home-section" aria-labelledby="bv-start-shelf-title">
    <div className="bv-home-head"><h2 id="bv-start-shelf-title">Start your shelf</h2><Button kind="text" onClick={hide}>Hide</Button></div>
    <div className="bv-home-card"><ListRows>
      {canScan && <ListRow full lead={<RowIcon icon={ScanBarcode} />} title="Scan books" detail="Point your camera at the barcodes" chevron onClick={() => openScan()} />}
      {library.libraryImport && !library.readOnly && <ListRow full lead={<RowIcon icon={Download} />} title="Import from Goodreads or StoryGraph" detail="Bring your shelves, reading dates and notes" chevron to="/switch" />}
      <ListRow full lead={<RowIcon icon={Search} />} title="Search" detail="Find a book by title or author" chevron onClick={search} />
      {noGenres && <ListRow full lead={<RowIcon icon={Sparkles} />} title="Tell us what you like" detail="Get better picks in under a minute." chevron to="/welcome" />}
    </ListRows></div>
  </section>;
}

// Home for an account with no books yet: one card of ways to fill a first shelf, with books to pick under it. The "shelf started" note sits
// right below the grid, where the third save happens.
export default function FirstRunHome() {
  const auth = useAuth(), library = useUserBooks(), narrow = useNarrow();
  // A reader who chose genres in onboarding gets books from them; one who skipped it gets the general mix.
  const request = useRequest(async () => {
    const forYou = await getForYou(30).catch(() => null);
    if (forYou?.has_preferences && forYou.items?.length) return { items: forYou.items.map(item => item.book) };
    return catalogueResponse(await getBooks({ sort: "mix", size: 30, cacheScope: `session:${auth.sessionGeneration}` }));
  }, `first-run:${auth.sessionGeneration}`);
  const pickArrive = useArrival(Boolean(request.data));
  const picks = firstImpressionOrder(request.data?.items || []).slice(0, PICKS);
  const saved = picks.filter(book => library.booksById[book.id]?.is_owned || library.booksById[book.id]?.is_wanted).length;
  return <div className="bv-home bv-reading-home bv-first-run">
    <HomeBand title="Welcome. Let’s fill your first shelf." />
    <div className="bv-container bv-home-body">
      <StartShelf narrow={narrow} />
      {/* Nothing until the books are here; Start your shelf above is the page's main content (no blank rows, 6 Dec 2026). */}
      {!request.loading && <section className={`bv-home-section ${pickArrive}`.trim()} aria-labelledby="bv-first-run-pick"><div className="bv-home-head"><h2 id="bv-first-run-pick">Pick a few books</h2></div>
        {request.error ? <Empty error title="The books couldn’t load." onRetry={request.retry}>Your library is unchanged.</Empty> : <SaveMarkTiles books={picks} className="bv-home-grid" />}
      </section>}
      {saved >= 3 && <p role="status" className="bv-home-done"><strong>Your shelf is started.</strong> <ButtonLink to="/my-books" kind="text" size="compact">Open My Books</ButtonLink></p>}
    </div>
  </div>;
}
