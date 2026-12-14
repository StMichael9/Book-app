import { useCallback, useEffect, useRef, useState } from "react";

// The profile payloads (own and public) read through one place: the three counts, who is reading now, and the bookcase's first page.
export const countsOf = (source, lists) => ({
  books: source?.counts?.books ?? source?.bookcase_total ?? source?.bookcase?.total ?? 0,
  lists: source?.counts?.lists ?? source?.list_count ?? lists?.length ?? 0,
  finished: source?.counts?.books_finished ?? source?.books_finished_year ?? 0,
  year: source?.counts?.year ?? new Date().getFullYear(),
});
// The API sends authors as plain names (["Chinua Achebe"]); the shared pieces (authorLabel, the cover jacket) read `author.name`.
const withAuthors = book => ({ ...book, authors: (book.authors || []).map(author => (typeof author === "string" ? { name: author } : author)) });

// Own entries carry `entry_id` (they link to the reading page); a visitor's carry only the book.
export const readingNowOf = source => (Array.isArray(source?.reading_now) ? source.reading_now : []).map(item => withAuthors({ ...item, book_id: item.book_id ?? item.id }));

// The bookcase's books, a page of 30 at a time. `fetchPage(offset)` returns { total, books }; the first page may come with the profile.
export function useBookcaseFeed(fetchPage, first) {
  const [state, setState] = useState({ books: (first?.books || []).map(withAuthors), total: first?.total ?? 0, loading: !first, error: false });
  const busy = useRef(false);
  const live = useRef({ count: 0, fetchPage });
  useEffect(() => { live.current = { count: state.books.length, fetchPage }; });
  const load = useCallback(async reset => {
    if (busy.current) return;
    busy.current = true;
    try {
      const page = await live.current.fetchPage(reset ? 0 : live.current.count);
      setState(previous => {
        const base = reset ? [] : previous.books, seen = new Set(base.map(book => book.id));
        return { books: [...base, ...(page.books || []).filter(book => !seen.has(book.id)).map(withAuthors)], total: page.total ?? 0, loading: false, error: false };
      });
    } catch { setState(previous => ({ ...previous, loading: false, error: true })); }
    busy.current = false;
  }, []);
  useEffect(() => { if (!first) load(true); }, [first, load]);
  return { ...state, hasMore: state.books.length < state.total && !state.error, more: () => load(false), reload: () => load(true) };
}
