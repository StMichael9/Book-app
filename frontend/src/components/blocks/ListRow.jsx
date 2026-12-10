import { Link } from "react-router-dom";
import { useId } from "react";
import { Check, ChevronRight } from "lucide-react";
import { Switch } from "./Switch.jsx";

// Block 3: one <li> holding one link or button across the row. Leading: a cover (xs), an avatar or an icon. Trailing: a chevron (it
// opens something), one compact Button, a quiet value, or a Switch (`toggle`); never two. `selected` (a pick-one list) puts a tick on the chosen row. A row with a Button is not itself a link, so the Button stays valid.
export function ListRows({ children, className = "", ...props }) { return <ul className={`bvb-rows ${className}`.trim()} {...props}>{children}</ul>; }

export function RowIcon({ icon: Icon }) { return <span className="bvb-row-icon" aria-hidden="true"><Icon /></span>; }

// `linkProps`: router state and an onClick for a row that links (a list that remembers where the reader was).
export function ListRow({ lead, title, detail, to, onClick, chevron = false, value, action, toggle, error, danger = false, full = false, after = null, selected, linkProps }) {
  const id = useId();
  if (import.meta.env?.DEV && [chevron, value != null, action != null, toggle != null].filter(Boolean).length > 1) console.error("A list row has one trailing element: a chevron, a button, a value or a switch.");
  const text = <span className="bvb-row-text"><span id={`${id}-title`} className={`bvb-row-title${danger ? " is-danger" : ""}${full ? " is-wrap" : ""}`}>{title}</span>{detail && <span id={`${id}-detail`} className={`bvb-row-detail${full ? " bvb-row-detail--full" : ""}`}>{detail}</span>}</span>;
  const leading = lead && <span className="bvb-row-lead">{lead}</span>;
  const trail = chevron ? <span className="bvb-row-trail" aria-hidden="true"><ChevronRight /></span> : value != null ? <span className="bvb-row-trail bvb-row-value">{value}</span> : selected ? <span className="bvb-row-trail" aria-hidden="true"><Check /></span> : null;
  if (toggle) return <li className="bvb-row"><div className="bvb-row-main bvb-row-static">{leading}{text}<span className="bvb-row-trail"><Switch checked={toggle.checked} busy={toggle.busy} onChange={toggle.onChange} labelledBy={`${id}-title`} describedBy={error ? `${id}-error` : detail ? `${id}-detail` : undefined} /></span></div>
    {error && <p className="bvb-field-error bvb-row-error" id={`${id}-error`} role="alert">{error}</p>}</li>;
  if (action) return <li className="bvb-row"><div className="bvb-row-main bvb-row-static">{leading}{text}<span className="bvb-row-trail">{action}</span></div>{after}</li>;
  const body = <>{leading}{text}{trail}</>;
  if (to) return <li className="bvb-row"><Link className="bvb-row-main" to={to} {...linkProps}>{body}</Link>{after}</li>;
  // A row that opens nothing is information, not a button.
  if (!onClick) return <li className="bvb-row"><div className="bvb-row-main bvb-row-static">{body}</div>{after}</li>;
  return <li className="bvb-row"><button type="button" className="bvb-row-main bvb-tap" onClick={onClick} aria-pressed={selected === undefined ? undefined : selected}>{body}</button>{after}</li>;
}
