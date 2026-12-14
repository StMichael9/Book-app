import { useState } from "react";
import { addBookcaseBooks, getBookcaseState, removeBookcaseBook } from "../../api/profile.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useRequest } from "../ui-v2/data.js";
import { Button } from "../blocks/index.js";

// The finish moment's one quiet text button, under the reactions: "Add to your profile". After a tap it becomes "Remove from your profile",
// which is the undo. Hidden when the book is already on the bookcase (and never a pop-up).
export default function AddToProfile({ bookId, readOnly = false }) {
  const auth = useAuth();
  const request = useRequest(() => getBookcaseState(bookId).catch(() => null), `finish-bookcase:${auth.sessionGeneration}:${bookId}`, Boolean(bookId) && auth.isAuthenticated && !readOnly);
  const [added, setAdded] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState("");
  if (!bookId || readOnly || !request.data || (request.data.on && !added)) return null;
  async function toggle() {
    setPending(true); setError("");
    try { if (added) await removeBookcaseBook(bookId); else await addBookcaseBooks([bookId]); setAdded(value => !value); } catch { setError("We couldn’t save that. Please try again."); }
    setPending(false);
  }
  return <div className="bv-add-to-profile"><Button kind="text" size="compact" disabled={pending} onClick={toggle}>{added ? "Remove from your profile" : "Add to your profile"}</Button>
    {error && <p role="alert" className="bv-field-error">{error}</p>}</div>;
}
