// Block 13: an on/off switch, only in a ListRow's trailing slot (see ListRow `toggle`). A pill with a knob: soft when off, green when
// on. It changes the setting at once; the row names it (aria-labelledby) and shows the error line on failure.
export function Switch({ checked, onChange, labelledBy, describedBy, disabled = false, busy = false }) {
  return <button type="button" role="switch" className="bvb-switch" aria-checked={checked} aria-labelledby={labelledBy} aria-describedby={describedBy} aria-busy={busy || undefined} aria-disabled={busy || undefined} disabled={disabled} onClick={() => { if (!busy) onChange(!checked); }}><span className="bvb-switch-knob" aria-hidden="true" /></button>;
}
