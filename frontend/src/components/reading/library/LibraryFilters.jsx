import { useEffect, useState } from "react";
import { searchLibraryFacet } from "../../../api/reading.js";
import { Button, Chip, ChipChoiceGroup, ChipRow, ListRow, ListRows, TextField } from "../../blocks/index.js";
import { SORTS, libraryApiParams } from "./libraryQuery.js";

const TOP = 5;

// Find an author among all of them (a library can hold far more than the top few). Results replace the list while typing.
function useAuthorSearch(state, text) {
  const [found, setFound] = useState(null);
  useEffect(() => {
    const needle = text.trim();
    if (!needle) { setFound(null); return undefined; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = libraryApiParams(state, { search: false });
      params.delete("q"); params.set("q", needle);
      searchLibraryFacet("author", params, controller.signal).then(result => setFound(Array.isArray(result?.items) ? result.items : []), () => {});
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
    // The search re-runs when the text or the other filters change.
  }, [text, state]);
  return found;
}

function Heading({ id, children }) { return <h3 className="bv-mybooks-grouphead" id={id}>{children}</h3>; }

// Chips with live counts from the last response. A chosen option stays on show even when it is not among the top few or the search results;
// an option with no name to show (a subject that is not a genre) is left out, so its key is never shown.
function Options({ group, options, state, labelFor, onToggle, label, limit = Infinity }) {
  const [expanded, setExpanded] = useState(false);
  const selected = state[group];
  const chosenOnly = selected.filter(value => !options.some(item => String(item.value) === value));
  const rows = [...chosenOnly.map(value => ({ value, label: labelFor(group, value), count: undefined })), ...options].filter(item => item.label);
  const shown = expanded ? rows : rows.filter((item, index) => index < limit || selected.includes(String(item.value)));
  return <>
    <ChipRow label={label}>{shown.map(item => <Chip key={item.value} selected={selected.includes(String(item.value))} count={item.count} disabled={item.count === 0 && !selected.includes(String(item.value))}
      onClick={() => onToggle(group, String(item.value), item.label)}>{item.label}</Chip>)}</ChipRow>
    {rows.length > limit && <Button kind="text" size="compact" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "Show fewer" : "Show more"}</Button>}
  </>;
}

// The body of the Sort and filters sheet: Sort, Genre, Length and an Author row. Choosing changes the list at once.
export default function LibraryFilters({ facets, state, labelFor, onToggle, onSort, onAuthors }) {
  const optionsOf = group => facets?.[group] || [];
  // Genres go by the app's one genre list: each option takes its name from there.
  const genres = optionsOf("subject").map(item => ({ ...item, label: labelFor("subject", String(item.value)) })).filter(item => item.label);
  const lengths = optionsOf("length");
  const authors = state.author.map(value => labelFor("author", value)).filter(Boolean);
  return <div className="bv-mybooks-filters">
    <section aria-labelledby="bv-filter-sort"><Heading id="bv-filter-sort">Sort</Heading>
      <ChipChoiceGroup label="Sort your books" name="sort" value={state.sort} onChange={onSort} options={SORTS.map(([value, label]) => ({ value, label }))} /></section>
    {(genres.length > 0 || state.subject.length > 0) && <section aria-labelledby="bv-filter-genre"><Heading id="bv-filter-genre">Genre</Heading>
      <Options group="subject" label="Genre" options={genres} state={state} labelFor={labelFor} onToggle={onToggle} limit={TOP} /></section>}
    {(lengths.length > 0 || state.length.length > 0) && <section aria-labelledby="bv-filter-length"><Heading id="bv-filter-length">Length</Heading>
      <Options group="length" label="Length" options={lengths} state={state} labelFor={labelFor} onToggle={onToggle} /></section>}
    <section aria-labelledby="bv-filter-author"><Heading id="bv-filter-author">Author</Heading>
      <ListRows><ListRow title={authors.length ? authors.join(", ") : "All authors"} onClick={onAuthors} chevron /></ListRows></section>
  </div>;
}

// The author finder: the one second layer. The field searches every author; the chosen ones stay on show.
export function AuthorFinder({ facets, state, labelFor, onToggle }) {
  const [text, setText] = useState("");
  const found = useAuthorSearch(state, text);
  return <div className="bv-mybooks-filters">
    <TextField label="Find an author" labelHidden type="search" placeholder="Find an author…" value={text} maxLength={100} onChange={event => setText(event.target.value)} />
    <Options group="author" label="Author" options={found ?? facets?.author ?? []} state={state} labelFor={labelFor} onToggle={onToggle} />
  </div>;
}
