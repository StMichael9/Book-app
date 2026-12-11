// Discover's shelf wording and addresses. The server sends keys and references; the headings are written here (approved by Michael, 10 Dec 2026).
export const SHELF_SUBLINES = {
  for_you: "From what you read, finish and love", recent_for_you: "Published in the last three years", short_for_you: "Under 220 pages", widely_read: "Loved by readers everywhere",
  recent: "Published in the last three years", short: "Under 220 pages", classics: "At least fifty years old",
};
const SHELF_HEADINGS = { for_you: "For you", recent_for_you: "New for you", short_for_you: "Short reads for you", widely_read: "Widely read", recent: "Recent", short: "Short reads", classics: "Classics" };
export function shelfHeading(shelf) {
  if (shelf.key === "because_finished") return shelf.ref?.book?.title ? `Because you finished ${shelf.ref.book.title}` : null;
  if (shelf.key === "more_by") return shelf.ref?.author?.name ? `More by ${shelf.ref.author.name}` : null;
  if (shelf.key === "genre") return shelf.ref?.tag?.label ? `Because you like ${shelf.ref.tag.label}` : null;
  return SHELF_HEADINGS[shelf.key] || null;
}
// The why line under a For you tile. The reason carries its own label.
export function reasonLine(reason) {
  const ref = reason?.ref;
  if (reason?.kind === "genre" && ref?.label) return `You like ${ref.label}`;
  if (reason?.kind === "author" && ref?.name) return `More by ${ref.name}`;
  if (reason?.kind === "like" && ref?.title) return `Because you liked ${ref.title}`;
  if (reason?.kind === "popular") return "Widely read";
  return null;
}
const SEE_ALL_KEYS = ["tag", "tags_match", "sort", "min_pages", "max_pages", "year_from", "year_to", "author"];
// A shelf's `query` (the /books parameters behind it) written as the address of its grid.
export function seeAllSearch(query = {}) {
  const next = new URLSearchParams({ view: "all" });
  for (const name of SEE_ALL_KEYS) [].concat(query[name] ?? []).forEach(value => { if (value !== "" && value != null) next.append(name, String(value)); });
  if (query.for_me === 1 || query.for_me === true || query.for_me === "1") next.set("for_me", "1");
  if (query.exclude_saved === true || query.exclude_saved === "true") next.set("exclude_saved", "true");
  return next.toString();
}
