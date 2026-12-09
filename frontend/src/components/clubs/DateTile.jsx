import "../../styles/ui-v2/date-tile.css";

// The date tile of the next meeting: the weekday small, the day number as the main figure. Shared by the club page and the locked Club shape
// (/admin/blocks/shapes), so the two cannot drift. Decorative: the row beside it says the date in words.
export default function DateTile({ weekday, day }) {
  return <span className="bvb-datetile" aria-hidden="true"><small>{weekday}</small><b>{day}</b></span>;
}
