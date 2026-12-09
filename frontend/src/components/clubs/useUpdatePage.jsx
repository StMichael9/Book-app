import { useState } from "react";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import UpdatePageSheet from "./UpdatePageSheet.jsx";

// "Update my page" for the club's book. After a save the club's data is refreshed (onChanged), which also opens the posts the new page unlocks.
export function useUpdatePage({ book, onChanged }) {
  const library = useUserBooks();
  const [open, setOpen] = useState(false);
  const dialog = open && book ? <UpdatePageSheet book={book} onClose={() => setOpen(false)} onSaved={result => { library.readingChanged(result?.entry); onChanged(); }} onFinished={result => { library.readingChanged(result?.entry); setOpen(false); onChanged(); }} /> : null;
  return { open: () => { if (book) setOpen(true); }, opening: false, error: "", dialog };
}
