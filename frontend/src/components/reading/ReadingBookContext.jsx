import { getBookById } from "../../api/books.js";
import { getBookDescription, getEntryDescription } from "../../api/descriptions.js";
import ClampedText from "../ui-v2/ClampedText.jsx";
import DescriptionBody from "../ui-v2/DescriptionBody.jsx";
import GetACopyBlock from "../ui-v2/GetACopyBlock.jsx";
import { useDescription } from "../ui-v2/useDescription.js";
import { Button, ButtonLink, Loading } from "../blocks/index.js";
import { formatYear, useRequest } from "../ui-v2/data.js";
import { useGenres } from "../ui-v2/useGenres.js";

// "About this book": the genres, the year and pages, the description and the ways to get a copy. Opened from the chevron row on the page.
export function ReadingBookDetails({ bookId, description, entryId }) {
  const request = useRequest(() => getBookById(bookId), `book:${bookId}`, Boolean(bookId));
  const { labelFor } = useGenres();
  const genreLabels = (request.data?.tags || []).map(tag => labelFor(tag.name)).filter(Boolean).slice(0, 4);
  const answer = useDescription(() => bookId ? getBookDescription(bookId) : getEntryDescription(entryId), bookId ? `book:${bookId}` : `entry:${entryId}`, Boolean(bookId || entryId));
  // The server picks the source. Until it answers the page keeps what it has; a failed answer falls back to exactly that.
  const answered = answer.status === "ok", own = bookId ? request.data?.description : description;
  // Markdown stars are stripped from our own text; a Google description is shown exactly as it came.
  const raw = answered ? answer.data.text : own, text = answered && answer.data.source === "google" ? raw : raw?.replace(/\*/g, ""), google = answered && answer.data.source === "google" && Boolean(text);
  // A private book shows its description when there is one, and nothing at all otherwise.
  if (!bookId && !text) return null;
  const shown = google ? <DescriptionBody text={text} link={answer.data.link} /> : text ? <ClampedText text={text} lines={2} className="bv-private-text bv-description-full bv-reading-synopsis" /> : answer.status === "error" && bookId ? <p className="bvr-sub">A description isn’t available for this book yet.</p> : null;
  return <section className="bvr-about" aria-label="About this book">
    {!bookId ? shown
      : request.loading ? <Loading lines={3} label="Loading book details…" />
      : request.error ? <div><p className="bvr-sub">The synopsis couldn’t load. Your reading is still available.</p><Button kind="text" onClick={request.retry}>Try book details again</Button></div>
      : <>
        {genreLabels.length > 0 && <p className="bv-book-subjects">{genreLabels.join(" · ")}</p>}
        {(request.data.published_year != null || request.data.page_count > 0) && <p className="bvr-sub">
          {request.data.published_year != null && `Published ${formatYear(request.data.published_year)}`}{request.data.published_year != null && request.data.page_count > 0 && " · "}{request.data.page_count > 0 && `About ${request.data.page_count} pages · your copy may differ`}
        </p>}
        {shown}
        <GetACopyBlock book={request.data} heading={false} />
      </>}
    {bookId && <div><ButtonLink kind="text" to={`/book/${bookId}`}>Full book details</ButtonLink></div>}
  </section>;
}
