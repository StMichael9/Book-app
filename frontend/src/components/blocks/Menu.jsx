import { useEffect, useId, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "./Button.jsx";
import { ListRow, ListRows } from "./ListRow.jsx";
import { Sheet } from "./Sheet.jsx";
import { useIsPhone } from "./useIsPhone.js";

// Block 8: everything-else menu. Trigger: an Icon button (the ⋯). Desktop: a popover under the trigger, revealed at quick. Phone: a Sheet
// of rows. A destructive item always goes last, in the danger tone, after a divider. Esc and an outside tap close it, and focus returns to
// the trigger. Trigger names read "Options for {thing}".
const ordered = items => [...items.filter(item => !item.danger), ...items.filter(item => item.danger)];

function MenuItems({ items, onPick }) {
  const list = ordered(items);
  return list.map((item, index) => <div key={item.id} role="none">
    {item.danger && index > 0 && !list[index - 1].danger && <hr className="bvb-menu-divider" role="separator" />}
    <button type="button" role="menuitem" className={`bvb-menu-item bvb-tap${item.danger ? " is-danger" : ""}`} onClick={() => onPick(item)}>{item.label}</button>
  </div>);
}

// The popover drawn in place, for the gallery.
export function MenuPanel({ items }) {
  return <div className="bvb-popover bvb-popover--static" role="menu" aria-label="Menu"><MenuItems items={items} onPick={() => {}} /></div>;
}

// `clear`: the trigger is the clear Icon button, for menus on a row (the page-level menu stays soft).
export function Menu({ label, items, title, clear = false }) {
  const [open, setOpen] = useState(false);
  const phone = useIsPhone();
  const trigger = useRef(null), panel = useRef(null), id = useId();
  const close = () => { setOpen(false); trigger.current?.focus(); };
  const pick = item => { if (phone) setOpen(false); else close(); item.onSelect?.(); };
  const popover = open && !phone;
  useEffect(() => {
    if (!popover) return undefined;
    panel.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true });
    const away = event => { if (!panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [popover]);
  const keys = event => {
    if (!popover) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Tab") { setOpen(false); return; }
    const entries = [...panel.current.querySelectorAll('[role="menuitem"]')], at = entries.indexOf(document.activeElement);
    const next = { ArrowDown: (at + 1) % entries.length, ArrowUp: (at + entries.length - 1) % entries.length, Home: 0, End: entries.length - 1 }[event.key];
    if (next !== undefined) { event.preventDefault(); entries[next]?.focus(); }
  };
  return <div className="bvb-menu" onKeyDown={keys}>
    <Button ref={trigger} kind="icon" clear={clear} aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={popover ? id : undefined} onClick={() => setOpen(value => !value)}><MoreHorizontal aria-hidden="true" /></Button>
    {popover && <div ref={panel} id={id} className="bvb-popover bvb-reveal bvb-reveal--rise" role="menu" aria-label={label}><MenuItems items={items} onPick={pick} /></div>}
    {phone && <Sheet open={open} onClose={() => setOpen(false)} title={title || label} width="list">
      <ListRows>{ordered(items).map(item => <ListRow key={item.id} title={item.label} danger={item.danger} onClick={() => pick(item)} />)}</ListRows>
    </Sheet>}
  </div>;
}
