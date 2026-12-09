import { useState } from "react";
import { getUpNext, putUpNext } from "../../api/home.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import { useRequest } from "../ui-v2/data.js";
import { MAX_PINS } from "./home/homeLogic.js";

// "Pin to Up next" / "Unpin" as a menu item on the reading page. A book being read, paused or finished is no longer "up next", and the server
// refuses to pin it, so it is never offered. `say` tells the page what happened (a quiet status line).
const UNPINNABLE = new Set(["reading", "paused", "finished"]);

export function useReadingPin(entry, say) {
  const auth = useAuth(), library = useUserBooks();
  const eligible = Boolean(entry?.book_id) && auth.isAuthenticated && library.readingActions && !library.readOnly && !UNPINNABLE.has(entry.reading_state);
  const request = useRequest(() => getUpNext().catch(() => null), `book-pins:${auth.sessionGeneration}:${library.revision}`, eligible);
  const [changed, setChanged] = useState({ base: null, pins: null });
  const command = useReadingCommand("Up next couldn’t be updated. Your pins are unchanged.");
  const pins = changed.base === request.data ? changed.pins : request.data;
  if (!eligible || !Array.isArray(pins)) return { item: null, error: "" };
  const pinned = pins.some(pin => pin.entry_id === entry.id);
  const toggle = () => {
    if (!pinned && pins.length >= MAX_PINS) { say(`Up next holds ${MAX_PINS} books. Unpin one first.`); return; }
    const next = pinned ? pins.filter(pin => pin.entry_id !== entry.id).map(pin => pin.entry_id) : [...pins.map(pin => pin.entry_id), entry.id];
    command.run(() => putUpNext(next), result => { setChanged({ base: request.data, pins: Array.isArray(result) ? result : [] }); say(pinned ? "Removed from Up next" : "Pinned to Up next"); });
  };
  return { item: { id: "pin", label: pinned ? "Unpin" : "Pin to Up next", onSelect: toggle }, error: command.error };
}
