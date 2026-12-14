import { useState } from "react";
import { addBookcaseBooks, getBookcaseState, pinBookcaseBook, removeBookcaseBook } from "../../api/profile.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { useRequest } from "../ui-v2/data.js";

const FAILED = "We couldn’t save that. Please try again.";

// The ⋯ menu items for "my profile": Add to your profile; once on it, Pin to your profile (a checkbox, hidden when three are pinned and this
// one isn't) and Remove from your profile. Only for a book in the reader's library. `say` is the page's quiet status line.
export function useBookcaseItems(bookId, inLibrary, say) {
  const auth = useAuth(), library = useUserBooks();
  const eligible = Boolean(bookId) && inLibrary && auth.isAuthenticated && !library.readOnly;
  const request = useRequest(() => getBookcaseState(bookId).catch(() => null), `bookcase-state:${auth.sessionGeneration}:${bookId}`, eligible);
  const [changed, setChanged] = useState({ base: null, state: null });
  const state = changed.base === request.data ? changed.state : request.data;
  if (!eligible || !state) return [];
  const run = async (action, next, message) => {
    try { await action(); setChanged({ base: request.data, state: next }); say?.(message); } catch { say?.(FAILED); }
  };
  if (!state.on) return [{ id: "bookcase-add", label: "Add to your profile", onSelect: () => run(() => addBookcaseBooks([bookId]), { on: true, pinned: false, pins_left: state.pins_left ?? 3 }, "Added to your profile") }];
  return [
    ...(state.pinned || state.pins_left > 0 ? [{ id: "bookcase-pin", label: "Pin to your profile", checkbox: true, checked: Boolean(state.pinned),
      onSelect: () => run(() => pinBookcaseBook(bookId, !state.pinned), { on: true, pinned: !state.pinned, pins_left: state.pins_left + (state.pinned ? 1 : -1) }, state.pinned ? "Unpinned from your profile" : "Pinned to your profile") }] : []),
    { id: "bookcase-remove", label: "Remove from your profile", onSelect: () => run(() => removeBookcaseBook(bookId), { on: false, pinned: false, pins_left: state.pinned ? state.pins_left + 1 : state.pins_left }, "Removed from your profile") },
  ];
}
