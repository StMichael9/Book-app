import { useEffect, useState } from "react";
import { ListRow, ListRows, Sheet } from "../blocks/index.js";
import { getClubExport, getExportSummary, getPastMeetings } from "../../api/clubs.js";
import DateTile from "./DateTile.jsx";
import { meetingWhen } from "./clubFormat.js";
import { VIDEO_CALL, rsvpCounts } from "./clubCopy.js";
import { DOWNLOAD, EXPORT_CLUB_DATA, EXPORT_FILES, EXPORT_INTRO, NAMES_ONLY, PAST_MEETINGS, PLUS_KEEPS_RECORD, downloaded, meetingsCount } from "../billing/extrasCopy.js";
import { CLOSE, SOMETHING_WRONG } from "../billing/billingCopy.js";

// Club extras (approved by Michael, 16 Dec): Export club data (free, owner only), and Past meetings (Club Plus and Club Large; a free
// club's owner is offered Club Plus instead).

function saveFile(blob, name) {
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const fileName = response => /filename="([^"]+)"/.exec(response.headers.get("content-disposition") || "")?.[1] || "club-export.zip";

// Export club data: what's in it (with counts when the server gives them), names only, then Download. After: one line names the file.
export function ExportSheet({ clubId, onClose, onDone }) {
  const [summary, setSummary] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { let live = true; getExportSummary(clubId).then(data => { if (live) setSummary(data); }, () => {}); return () => { live = false; }; }, [clubId]);
  async function download() {
    setBusy(true); setError("");
    try {
      const response = await getClubExport(clubId);
      const name = fileName(response);
      saveFile(await response.blob(), name);
      onDone(downloaded(name));
    } catch { setError(SOMETHING_WRONG); setBusy(false); }
  }
  return <Sheet open onClose={() => { if (!busy) onClose(); }} title={EXPORT_CLUB_DATA} primary={{ label: DOWNLOAD, busy, props: { onClick: download } }}>
    <div className="bvb-sheet-form">
      <p className="bvb-sheet-text">{EXPORT_INTRO}</p>
      <ListRows>{EXPORT_FILES.map(([key, label, count]) => <ListRow key={key} title={label} value={summary ? count(summary[key]) : undefined} />)}</ListRows>
      <p className="bvb-shape-sub">{NAMES_ONLY}</p>
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </div>
  </Sheet>;
}

export function MeetingRow({ meeting }) {
  const start = new Date(meeting.starts_at), line = rsvpCounts(meeting.counts || {});
  const detail = <>{(meeting.place || meeting.link) && <span className="bvb-line">{meeting.place || VIDEO_CALL}</span>}{line && <span className="bvb-line">{line}</span>}</>;
  return <ListRow lead={<DateTile weekday={start.toLocaleDateString("en-GB", { weekday: "short" })} day={start.getDate()} />} title={meetingWhen(meeting.starts_at)} detail={detail} full />;
}

// Past meetings, newest first, each with the meeting card's own lines.
export function PastMeetingsSheet({ clubId, onClose }) {
  const [items, setItems] = useState(null), [error, setError] = useState(false);
  useEffect(() => { let live = true; getPastMeetings(clubId).then(data => { if (live) setItems(data.items || []); }, () => { if (live) setError(true); }); return () => { live = false; }; }, [clubId]);
  return <Sheet open onClose={onClose} title={PAST_MEETINGS} width="list" cancelLabel={CLOSE}>
    {error ? <p className="bvb-field-error" role="alert">{SOMETHING_WRONG}</p>
      : <ListRows aria-label={PAST_MEETINGS}>{(items || []).map(meeting => <MeetingRow key={meeting.id} meeting={meeting} />)}</ListRows>}
  </Sheet>;
}

// The one row under the Next meeting card: on a paid club, "Past meetings · {n} meetings"; on a free club, only its owner (who can buy)
// sees "Club Plus keeps a record of every meeting.", which opens the Club plan sheet. Members of a free club see nothing.
export function PastMeetingsRow({ club, owner, onOpen, onPlan }) {
  if (club.past_meetings != null) {
    return club.past_meetings > 0 ? <ListRows><ListRow title={PAST_MEETINGS} detail={meetingsCount(club.past_meetings)} chevron onClick={onOpen} /></ListRows> : null;
  }
  return owner && onPlan ? <ListRows><ListRow title={PAST_MEETINGS} detail={PLUS_KEEPS_RECORD} chevron onClick={onPlan} /></ListRows> : null;
}
