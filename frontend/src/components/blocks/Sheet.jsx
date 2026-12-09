import { NativeDialog } from "../ui-v2/primitives.jsx";
import { Button } from "./Button.jsx";

// Block 9: the shared NativeDialog in one style. Phone: a bottom sheet with a grabber and the surface radius on its top corners, rising
// at move. Desktop: centred, 480 wide for forms and 640 for lists. One pinned action bar: the primary full width, with Cancel as a text
// button beside it on desktop and below it on phones. A confirm names its action; it is never "OK".
export function SheetActions({ primary, cancelLabel = "Cancel", onCancel }) {
  return <div className="bvb-sheet-actions">
    {primary && <Button kind="primary" tone={primary.danger ? "danger" : undefined} confirm={primary.danger} busy={primary.busy} {...primary.props}>{primary.label}</Button>}
    <Button kind="text" disabled={Boolean(primary?.busy)} onClick={onCancel}>{cancelLabel}</Button>
  </div>;
}

// `bare`: no action bar of its own, for a sheet whose content already carries its buttons (one bar only, never two).
export function Sheet({ open, onClose, title, width = "form", primary, cancelLabel, children, focusTitle, bare = false }) {
  return <NativeDialog open={open} onClose={onClose} title={title} focusTitle={focusTitle} className={`bvb-sheet bvb-sheet--${width}`}>
    {children}
    {!bare && <SheetActions primary={primary} cancelLabel={cancelLabel} onCancel={onClose} />}
  </NativeDialog>;
}

// The same surface drawn in place (the gallery shows it beside the live one; it is never used in the app).
export function SheetPanel({ title, children, primary, cancelLabel, phone = false }) {
  return <div className={`bvb-sheet-panel${phone ? " bvb-sheet-panel--phone" : ""}`}>{phone && <div className="bvb-grabber" aria-hidden="true" />}<h3>{title}</h3>{children}<SheetActions primary={primary} cancelLabel={cancelLabel} onCancel={() => {}} /></div>;
}
