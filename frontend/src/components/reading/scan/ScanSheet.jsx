import { useEffect, useRef, useState } from "react";
import { Check, Flashlight, X } from "lucide-react";
import { useUserBooks } from "../../../hooks/UserBooksContext.jsx";
import { BookCover, Button, NativeDialog } from "../../ui-v2/primitives.jsx";
import { trackEvent } from "../../ui-v2/events.js";
import { classifyScan, createRepeatGuard, typedIsbn } from "./decoder.js";
import { SCAN_COPY, platformTip } from "./scanCopy.js";
import { isSaveable, saveRow, useScanList } from "./scanList.js";
import { useCamera } from "./useCamera.js";
import "../../../styles/ui-v2/scan-sheet.css";

const TROUBLE_MS = 8000, FOCUS_HINT_MS = 6000;
const stateLine = row => ({
  looking: "Looking up…", waiting: "Looking up…",
  found: row.authors?.join(", ") || "",
  on_shelf: "Already on your shelf",
  not_found: "We’ll find this one — saved for now",
  failed: "Couldn’t look this up.",
}[row.state]);


// What the card over the camera says about the latest scan. The words are the list's own, so the card and the row never disagree.
function cardFor(row, count) {
  const looking = row.state === "looking" || row.state === "waiting";
  const title = row.title || (looking ? row.isbn : `ISBN ${row.isbn}`);
  const line = looking ? "Looking up…" : row.state === "on_shelf" ? "Already on your shelf" : row.state === "failed" ? "Couldn’t look this up." : `Added · ${count} scanned`;
  return { title, line, settled: !looking };
}

function Row({ row, onRemove, onRetry }) {
  const looking = row.state === "looking" || row.state === "waiting";
  const title = row.title || (looking ? row.isbn : `ISBN ${row.isbn}`);
  return <li className={`bv-scan-row is-${row.state}`} data-isbn={row.isbn}>
    <div className="bv-scan-cover" aria-hidden="true">{looking || !row.title ? <span className="bv-scan-cover-blank" /> : <BookCover book={{ title: row.title, cover_image_url: row.cover, authors: [] }} size="small" decorative />}</div>
    <div className="bv-scan-text">
      <p className="bv-scan-title">{title}</p>
      <p className="bv-scan-state" role={row.state === "failed" ? "alert" : undefined}>{stateLine(row)}</p>
      {row.state === "failed" && <Button variant="quiet" className="bv-scan-retry" onClick={() => onRetry(row.isbn)}>Retry</Button>}
    </div>
    <button type="button" className="bv-scan-remove" aria-label={`Remove ${row.title || `ISBN ${row.isbn}`}`} onClick={() => onRemove(row.isbn)}><X aria-hidden="true" /></button>
  </li>;
}

// Scan books: a sheet over My Books. A phone shows the camera and collects what it reads; any screen can type an ISBN, and both feed the
// same list. Add N books saves the whole list at once.
export default function ScanSheet({ open, onClose, camera: wantCamera, initialIsbns = [] }) {
  const library = useUserBooks();
  const list = useScanList();
  const guard = useRef(createRepeatGuard()), seeded = useRef(false);
  const [owned, setOwned] = useState(true), [typed, setTyped] = useState(""), [typedError, setTypedError] = useState(""), [saving, setSaving] = useState(false), [saveError, setSaveError] = useState("");
  // The latest accepted scan: a tick on the aiming box for 0.6 s, and a card over the camera until 3 s after its answer (or the next scan).
  const [latest, setLatest] = useState(null), [flash, setFlash] = useState(0), [cardOpen, setCardOpen] = useState(false), scanId = useRef(0);
  const [focusHint, setFocusHint] = useState(false), hinted = useRef(false);
  const [notIsbn, setNotIsbn] = useState(false), [trouble, setTrouble] = useState(false), [troubleOpen, setTroubleOpen] = useState(false), [idleStamp, setIdleStamp] = useState(0), misread = useRef({ code: "", at: 0 });
  const accept = code => {
    const kind = classifyScan(code);
    // A barcode that is not an ISBN is named only when the same one is read twice within two seconds, so one misread never flashes it.
    if (kind === "non_isbn") {
      const now = Date.now(), seen = misread.current;
      misread.current = { code, at: now };
      if (seen.code === code && now - seen.at < 2000) setNotIsbn(on => { if (!on) trackEvent("scan_non_isbn"); return true; });
      return;
    }
    if (kind !== "isbn" || !guard.current(code)) return;
    setNotIsbn(false); setTrouble(false); setTroubleOpen(false); setIdleStamp(Date.now()); setFocusHint(false);
    try { navigator.vibrate?.(30); } catch { /* not every device can */ }
    list.add(code);
    scanId.current += 1;
    setLatest({ isbn: code, id: scanId.current }); setFlash(scanId.current); setCardOpen(true);
  };
  useEffect(() => {
    if (!flash) return undefined;
    const timer = setTimeout(() => setFlash(0), 600);
    return () => clearTimeout(timer);
  }, [flash]);
  const latestRow = latest ? list.rows.find(row => row.isbn === latest.isbn) : null;
  const card = latestRow ? cardFor(latestRow, list.rows.length) : null;
  const cardSettled = Boolean(card?.settled);
  useEffect(() => {
    if (!latest || !cardSettled) return undefined;
    const timer = setTimeout(() => setCardOpen(false), 3000);
    return () => clearTimeout(timer);
  }, [latest, cardSettled]);
  const showCard = Boolean(cardOpen && card);
  const { video, aim, camera, tools, toggleTorch, dismissTip, focusAt } = useCamera(open && wantCamera, accept);
  // One count per opening of the camera sheet (the sheet is remounted each time it opens). Counting never blocks the sheet.
  const counted = useRef(false);
  useEffect(() => {
    if (counted.current || !open || !wantCamera) return;
    counted.current = true; trackEvent("scan_opened");
  }, [open, wantCamera]);
  // Eight seconds of the camera running with nothing read: offer the tips. Counted only before the first read: a pause after a book was
  // read is not giving up.
  useEffect(() => {
    if (camera !== "on") return undefined;
    const timer = setTimeout(() => { setTrouble(true); if (!idleStamp) trackEvent("scan_timeout"); }, TROUBLE_MS);
    return () => clearTimeout(timer);
  }, [camera, idleStamp]);
  useEffect(() => {
    if (!notIsbn) return undefined;
    const timer = setTimeout(() => setNotIsbn(false), 8000);
    return () => clearTimeout(timer);
  }, [notIsbn]);
  // "Tap the barcode to focus." once per sheet, where tap to focus works: until the first tap, the first read, or a few seconds.
  useEffect(() => {
    if (camera !== "on" || !tools.focus || hinted.current) return undefined;
    hinted.current = true; setFocusHint(true);
    const timer = setTimeout(() => setFocusHint(false), FOCUS_HINT_MS);
    return () => clearTimeout(timer);
  }, [camera, tools.focus]);
  const tapToFocus = event => {
    if (!tools.focus || event.target.closest("button")) return;
    const box = event.currentTarget.getBoundingClientRect();
    setFocusHint(false);
    focusAt(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)));
  };
  const typeIt = () => { document.getElementById("bv-scan-isbn")?.focus(); };
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    for (const isbn of initialIsbns) list.add(isbn);
  });
  const lookingUp = list.rows.some(row => row.state === "looking" || row.state === "waiting");
  const saveable = list.rows.filter(isSaveable);

  function submitTyped(event) {
    event.preventDefault();
    const isbn = typedIsbn(typed);
    if (!isbn) { setTypedError("Enter a valid ISBN."); return; }
    setTypedError(""); setTyped(""); list.add(isbn);
    if (wantCamera) trackEvent("scan_typed");
  }
  async function addAll() {
    setSaving(true); setSaveError("");
    const failed = [];
    for (const row of saveable) {
      try { await saveRow(row, owned, row.requestId); list.remove(row.isbn); } catch { failed.push(row.isbn); }
    }
    // How many books this Add saved (the server takes 1 to 100 per event).
    if (saveable.length > failed.length) trackEvent("scan_added", { n: Math.min(100, saveable.length - failed.length) });
    library.readingChanged();
    setSaving(false);
    if (failed.length) { setSaveError("Some books couldn’t be added. Try again."); return; }
    onClose();
  }
  return <NativeDialog open={open} onClose={() => { if (!saving) onClose(); }} title="Scan books" className="bv-scan-sheet">
    <div className="bv-scan-body">
      <div className="bv-scan-top">
      {wantCamera && <div className={`bv-scan-camera is-${camera}${flash ? " is-flash" : ""}${showCard ? " has-card" : ""}`} onPointerUp={tapToFocus}>
        <video ref={video} muted playsInline aria-hidden="true" />
        {tools.torch && <button type="button" className="bv-scan-light" aria-label={tools.torchOn ? SCAN_COPY.lightOff : SCAN_COPY.lightOn} aria-pressed={tools.torchOn} onClick={toggleTorch}><Flashlight size={18} strokeWidth={2} aria-hidden="true" /></button>}
        <div className="bv-scan-aim" ref={aim} aria-hidden="true"><span className="bv-scan-tick"><Check /></span></div>
        {camera !== "refused" && camera !== "none" && <p className="bv-scan-hint">Fit the barcode in the box</p>}
        <div className={`bv-scan-card${showCard ? " is-open" : ""}`} aria-hidden="true">
          <div className="bv-scan-cover">{latestRow?.title ? <BookCover book={{ title: latestRow.title, cover_image_url: latestRow.cover, authors: [] }} size="small" decorative /> : <span className="bv-scan-cover-blank" />}</div>
          <div className="bv-scan-text"><p className="bv-scan-title">{card?.title}</p><p className="bv-scan-state">{card?.line}</p></div>
        </div>
      </div>}
      <p className="bv-sr-only" role="status" aria-live="polite">{showCard && card?.settled ? `${card.title}. ${card.line}` : ""}</p>
      {wantCamera && focusHint && camera === "on" && <p className="bv-scan-notice">{SCAN_COPY.tapFocus}</p>}
      {wantCamera && camera === "refused" && <div className="bv-scan-notice" role="status"><p>{SCAN_COPY.blocked}</p><Button variant="secondary" onClick={typeIt}>{SCAN_COPY.type}</Button></div>}
      {wantCamera && camera === "none" && <p className="bv-scan-notice" role="status">Camera’s off. Type the ISBN instead.</p>}
      {wantCamera && tools.tip && camera === "on" && <div className="bv-scan-notice bv-scan-tip" role="status"><p>{SCAN_COPY.tip}</p>{platformTip() && <p>{platformTip()}</p>}<Button variant="secondary" onClick={dismissTip}>{SCAN_COPY.gotIt}</Button></div>}
      {wantCamera && notIsbn && <div className="bv-scan-notice" role="status"><p><b>{SCAN_COPY.notIsbn}</b></p><p>{SCAN_COPY.notIsbnHelp}</p><Button variant="secondary" onClick={typeIt}>{SCAN_COPY.type}</Button></div>}
      {wantCamera && trouble && camera === "on" && !notIsbn && (troubleOpen
        ? <div className="bv-scan-notice" role="status"><ul className="bv-scan-tips">{[tools.torch && SCAN_COPY.tipLight, SCAN_COPY.tipFurther, SCAN_COPY.tipFlat, SCAN_COPY.tipGlare].filter(Boolean).map(line => <li key={line}>{line}</li>)}</ul><Button variant="secondary" onClick={typeIt}>{SCAN_COPY.type}</Button></div>
        : <button type="button" className="bv-scan-trouble" aria-expanded="false" onClick={() => setTroubleOpen(true)}>{SCAN_COPY.trouble}</button>)}
      <form className="bv-scan-type" onSubmit={submitTyped} noValidate>
        <label htmlFor="bv-scan-isbn">Type an ISBN</label>
        <div className="bv-scan-type-row">
          <input id="bv-scan-isbn" type="text" inputMode="numeric" autoComplete="off" value={typed} aria-invalid={typedError ? "true" : undefined} aria-describedby={typedError ? "bv-scan-isbn-error" : undefined}
            onChange={event => { setTyped(event.target.value); setTypedError(""); }} />
          <Button type="submit" variant="secondary">Add</Button>
        </div>
        {typedError && <p id="bv-scan-isbn-error" className="bv-field-error">{typedError}</p>}
      </form>
      <div className="bv-scan-shelf" role="group" aria-label="Shelf">
        <button type="button" className="bv-scan-pill" aria-pressed={owned} onClick={() => setOwned(true)}>I own it</button>
        <button type="button" className="bv-scan-pill" aria-pressed={!owned} onClick={() => setOwned(false)}>Want to read</button>
      </div>
      </div>
      {list.rows.length > 0 && <ul className="bv-scan-list" aria-label="Scanned books">{list.rows.map(row => <Row key={row.isbn} row={row} onRemove={list.remove} onRetry={list.retry} />)}</ul>}
    </div>
    <div className="bv-scan-foot">
      {saveError && <p role="alert" className="bv-field-error">{saveError}</p>}
      <Button className="bv-scan-add" disabled={saveable.length === 0 || lookingUp || saving} onClick={addAll}>{saving ? "Adding…" : `Add ${saveable.length} ${saveable.length === 1 ? "book" : "books"}`}</Button>
    </div>
  </NativeDialog>;
}
