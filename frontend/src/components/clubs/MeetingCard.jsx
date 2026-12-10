import { useState } from "react";
import { meetingCalendarUrl, setRsvp } from "../../api/clubs.js";
import { ButtonLink, ChipChoiceGroup, ListRow, ListRows } from "../blocks/index.js";
import DateTile from "./DateTile.jsx";
import { meetingWhen } from "./clubFormat.js";
import { ADD_TO_CALENDAR, JOIN_CALL, NEXT_MEETING, RSVP_CHOICES, VIDEO_CALL, rsvpCounts } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// The next meeting: a date tile row (when, where, and the counts), your answer as chips (one tap, shown to the club as counts), Join call and Add to
// calendar as text buttons. Your answer is saved at once; if the save fails it goes back to what it was, with the usual save-error line.
export default function MeetingCard({ clubId, meeting, onAnswered }) {
  const [answer, setAnswer] = useState(null), [counts, setCounts] = useState(null), [error, setError] = useState("");
  const mine = answer === null ? meeting.my_rsvp ?? "" : answer, shown = counts || meeting.counts || {};
  async function choose(status) {
    if (status === mine) return;
    const before = { answer, counts };
    const next = { ...shown };
    if (mine) next[mine] = Math.max(0, (next[mine] || 0) - 1);
    next[status] = (next[status] || 0) + 1;
    setAnswer(status); setCounts(next); setError("");
    try {
      const saved = await setRsvp(clubId, meeting.id, status);
      setAnswer(saved?.my_rsvp ?? status); setCounts(saved?.counts || next);
      onAnswered?.();
    } catch { setAnswer(before.answer); setCounts(before.counts); setError(SAVE_FAILED); }
  }
  const line = rsvpCounts(shown), start = new Date(meeting.starts_at);
  const detail = <>{(meeting.place || meeting.link) && <span className="bvb-line">{meeting.place || VIDEO_CALL}</span>}{line && <span className="bvb-line">{line}</span>}</>;
  return <section aria-labelledby="bv-club-meeting-h">
    <div className="bvb-shape-sechead"><h2 id="bv-club-meeting-h" className="bvb-shape-h3">{NEXT_MEETING}</h2>
      <ButtonLink kind="text" href={meetingCalendarUrl(clubId, meeting.id)} download>{ADD_TO_CALENDAR}</ButtonLink></div>
    <ListRows><ListRow lead={<DateTile weekday={start.toLocaleDateString("en-GB", { weekday: "short" })} day={start.getDate()} />} title={meetingWhen(meeting.starts_at)} detail={detail} full /></ListRows>
    <div className="bvb-shape-gap bvb-rsvp"><ChipChoiceGroup label={NEXT_MEETING} name={`rsvp-${meeting.id}`} value={mine} onChange={choose} options={RSVP_CHOICES.map(([value, label]) => ({ value, label }))} /></div>
    {meeting.link && <div className="bvb-stack"><ButtonLink kind="text" href={meeting.link} target="_blank" rel="noopener noreferrer">{JOIN_CALL}</ButtonLink></div>}
    {error && <p className="bvb-field-error" role="alert">{error}</p>}
  </section>;
}
