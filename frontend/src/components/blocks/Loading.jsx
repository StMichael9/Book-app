import { ClothBlank } from "../ui-v2/primitives.jsx";

// Block 12: one family. Covers are cloth jackets, never grey. Text is soft bars at line height that breathe between .6 and 1 over 1.2 s
// (off under reduced motion). One visually hidden status per region reads "Loading…".
// Cloth tones in the order sage, rust, ivory, so two covers side by side differ.
const TONES = [0, 2, 1];
const WIDTHS = ["80%", "55%", "68%", "40%"];
export function Loading({ covers = 0, lines = 0, label = "Loading…" }) {
  return <div className="bvb-loading" role="status" aria-busy="true"><span className="bv-sr-only">{label}</span>
    {covers > 0 && <div className="bvb-loading-covers bvb-blank" aria-hidden="true">{Array.from({ length: covers }, (_, index) => <div key={index} className="bvb-cover bvb-cover--m"><div className="bv-cover bv-cover--loading"><ClothBlank index={TONES[index % TONES.length]} /></div></div>)}</div>}
    {lines > 0 && <div className="bvb-bars" aria-hidden="true">{Array.from({ length: lines }, (_, index) => <div key={index} className="bvb-bar" style={{ width: WIDTHS[index % WIDTHS.length] }} />)}</div>}
  </div>;
}
