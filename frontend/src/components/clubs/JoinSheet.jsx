import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getInviteByCode } from "../../api/clubs.js";
import { Button, Sheet, TextField } from "../blocks/index.js";
import { useWide } from "./useWide.js";
import { useCamera } from "../reading/scan/useCamera.js";
import { cleanCode, inviteTokenOf } from "./clubFormat.js";
import { CAMERA_BLOCKED, CAMERA_OFF, INVITE_CODE, JOIN, JOIN_A_CLUB, JOIN_HELP, OR_TYPE_CODE, POINT_AT_QR, SCAN_A_QR_CODE, WRONG_CODE } from "./clubCopy.js";

const SAVE_FAILED = "That couldn’t be saved. Please try again.";

// Join a club: type the invite code (or scan its QR code), and go on to the usual join page for that club. On a phone the camera starts when the sheet opens and the
// code field sits under it; on a laptop the code comes first and scanning is a button.
export default function JoinSheet({ onClose }) {
  const navigate = useNavigate();
  const phone = !useWide() && Boolean(navigator.mediaDevices?.getUserMedia);
  const [code, setCode] = useState(""), [error, setError] = useState(""), [pending, setPending] = useState(false), [scanning, setScanning] = useState(phone), went = useRef(false);
  async function join(event) {
    event.preventDefault();
    const clean = cleanCode(code);
    if (!clean || pending) return;
    setPending(true); setError("");
    try { const preview = await getInviteByCode(clean); navigate(`/c/${preview.token}`); }
    catch (failure) { setError(failure?.status === 404 ? WRONG_CODE : SAVE_FAILED); setPending(false); }
  }
  const scanned = text => {
    if (went.current) return;
    const token = inviteTokenOf(text);
    if (!token) { setError(WRONG_CODE); return; }
    went.current = true; navigate(`/c/${token}`);
  };
  const { video, camera } = useCamera(scanning, scanned, "qr");
  const noCamera = scanning && (camera === "refused" || camera === "none");
  useEffect(() => { if (phone && noCamera) document.getElementById("bv-club-code")?.focus(); }, [phone, noCamera]);
  return <Sheet open onClose={() => { if (!pending) onClose(); }} title={JOIN_A_CLUB} primary={{ label: JOIN, busy: pending, props: { type: "submit", form: "bv-club-join-form", disabled: !cleanCode(code) } }}>
    {phone && <>
      {noCamera ? <p className="bvb-shape-sub" role="status">{camera === "refused" ? CAMERA_BLOCKED : CAMERA_OFF}</p>
        : <div className={`bv-scan-camera bvb-qr-camera is-${camera}`}><video ref={video} muted playsInline aria-hidden="true" /></div>}
      {!noCamera && <p className="bvb-shape-sub bvb-or-caption">{POINT_AT_QR}</p>}
      <p className="bvb-or">{OR_TYPE_CODE}</p>
    </>}
    <form id="bv-club-join-form" onSubmit={join} noValidate aria-busy={pending} className="bvb-sheet-form">
      <TextField label={INVITE_CODE} id="bv-club-code" className="bvb-code-field" value={code} maxLength={20} autoComplete="off" autoCapitalize="characters" spellCheck="false" aria-invalid={error ? "true" : undefined} onChange={event => { setCode(event.target.value.toUpperCase()); setError(""); }} />
      {error && <p className="bvb-field-error" role="alert">{error}</p>}
    </form>
    {phone ? <p className="bvb-shape-sub">{JOIN_HELP}</p> : <>
      {scanning && !noCamera && <div className={`bv-scan-camera bvb-qr-camera is-${camera}`}><video ref={video} muted playsInline aria-hidden="true" /></div>}
      {noCamera && <p className="bvb-shape-sub" role="status">{camera === "refused" ? CAMERA_BLOCKED : CAMERA_OFF}</p>}
      <div className="bvb-sheet-form"><div><Button kind="secondary" disabled={scanning} onClick={() => { setError(""); setScanning(true); }}>{SCAN_A_QR_CODE}</Button></div><p className="bvb-shape-sub">{JOIN_HELP}</p></div>
    </>}
  </Sheet>;
}
