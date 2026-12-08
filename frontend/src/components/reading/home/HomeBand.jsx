// The cloth band at the top of Home (DESIGN.md): the greeting and one muted line. It never carries a cover; the books being read rest on its lower edge.
export default function HomeBand({ title, children, resting = false }) {
  return <div className={`bv-home-band${resting ? " has-cards" : ""}`}><div className="bv-container"><h1>{title}</h1>{children}</div></div>;
}
