import { Link } from "react-router-dom";
import { buttonClass } from "./buttonClass.js";

// Block 4: four kinds (primary, secondary, text, icon), two sizes (default 48, compact 40 with a 44 hit area) and one tone (danger).
// Primary is one per screen. Danger is text or secondary; filled (primary + danger) only on the final confirm in a sheet.
function check({ kind, tone, confirm, ...props }) {
  if (!import.meta.env?.DEV) return;
  if (kind === "icon" && !props["aria-label"]) console.error("Button kind=icon needs an aria-label.");
  if (kind === "primary" && tone === "danger" && !confirm) console.error("A filled danger button is only for the final confirm in a sheet (pass confirm).");
  if (tone === "danger" && kind === "icon") console.error("Danger is for text or secondary buttons.");
}

// Busy keeps keyboard focus (aria-disabled, clicks ignored); only a truly disabled button is `disabled`.
export function Button({ kind = "secondary", size = "default", tone, busy = false, onBand = false, full = false, clear = false, confirm = false, className = "", children, disabled, onClick, ...props }) {
  check({ kind, tone, confirm, ...props });
  return <button type="button" className={buttonClass({ kind, size, tone, onBand, full, clear, className })} disabled={disabled} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={busy ? undefined : onClick} {...props}>{children}</button>;
}

// The same four kinds as a link, for something that navigates.
export function ButtonLink({ to, href, kind = "secondary", size = "default", tone, onBand = false, full = false, clear = false, className = "", children, ...props }) {
  const cls = buttonClass({ kind, size, tone, onBand, full, clear, className });
  return to ? <Link className={cls} to={to} {...props}>{children}</Link> : <a className={cls} href={href} {...props}>{children}</a>;
}
