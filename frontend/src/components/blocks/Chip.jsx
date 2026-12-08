import { useId } from "react";

// Block 5. Chips filter or pick; they never start an action. A filter chip is a <button aria-pressed>; a one-of choice is a radio
// input inside a role="radiogroup". The row scrolls sideways on phones with edge fades.
export function ChipRow({ label, children, ...props }) { return <div className="bvb-chips" role="group" aria-label={label} {...props}>{children}</div>; }

export function Chip({ selected = false, count, children, className = "", ...props }) {
  return <button type="button" className={`bvb-chip bvb-tap ${className}`} aria-pressed={selected} {...props}>{children}{count ? <small>{count}</small> : null}</button>;
}

export function ChipChoiceGroup({ label, name, value, onChange, options }) {
  const id = useId();
  return <div className="bvb-chips" role="radiogroup" aria-label={label}>{options.map(option => <label key={option.value} className="bvb-chip bvb-tap">
    <input type="radio" className="bvb-chip-input" name={`${id}-${name}`} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} disabled={option.disabled} />
    {option.label}{option.count ? <small>{option.count}</small> : null}</label>)}</div>;
}
