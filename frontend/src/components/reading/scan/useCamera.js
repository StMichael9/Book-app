import { useEffect, useRef, useState } from "react";
import { trackEvent } from "../../ui-v2/events.js";
import { aimRegion, startDecoder } from "./decoder.js";
import { markTipDone, shouldOfferTip } from "./scanCopy.js";

const DEFAULT_ZOOM = 2;

// The camera: asks for permission, reads barcodes while the sheet is open and the page is showing, and stops every track otherwise.
export function useCamera(enabled, onCode, mode = "isbn") {
  const video = useRef(null), aim = useRef(null), onCodeRef = useRef(onCode);
  const [camera, setCamera] = useState(enabled ? "asking" : "off");
  const track = useRef(null);
  const [tools, setTools] = useState({ torch: false, torchOn: false, tip: false, focus: false, continuous: false });
  useEffect(() => { onCodeRef.current = onCode; });
  useEffect(() => {
    if (!enabled) return undefined;
    let stream = null, stop = null, gone = false, openId = 0;
    const stopTracks = media => media?.getTracks().forEach(track => track.stop());
    // Releasing also retires any open() still waiting on the camera, the video or the decoder.
    const release = () => {
      openId += 1;
      stop?.(); stop = null;
      stopTracks(stream); stream = null; track.current = null;
      if (video.current) video.current.srcObject = null;
      setTools(current => ({ ...current, torch: false, torchOn: false, focus: false }));
    };
    async function open() {
      if (!navigator.mediaDevices?.getUserMedia) { setCamera("none"); return; }
      const id = ++openId, stale = () => gone || id !== openId;
      setCamera("asking");
      let opened = null, decoderStop = null;
      // Whatever a retired open() started is stopped here, and it changes nothing else.
      const abandon = () => { decoderStop?.(); stopTracks(opened); if (video.current?.srcObject === opened) video.current.srcObject = null; };
      try {
        // The tip is never for the first open. It is for a later open where the browser asks for the camera again, once per device.
        let prompting = true;
        try { const status = await navigator.permissions?.query({ name: "camera" }); if (status) prompting = status.state === "prompt"; } catch { /* no permissions API: a later open counts */ }
        const later = shouldOfferTip(), offerTip = prompting && later;
        if (stale()) return;
        opened = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, facingMode: { ideal: "environment" } }, audio: false });
        if (stale() || document.hidden) { abandon(); return; }
        stream = opened;
        const found = opened.getVideoTracks?.()[0] || null, capabilities = found?.getCapabilities?.() || {};
        track.current = found;
        const apply = constraint => Promise.resolve(found?.applyConstraints?.({ advanced: [constraint] })).catch(() => {});
        // Continuous focus, and about 2x zoom so the phone can be held 20 to 30 cm away, where it can focus.
        if (capabilities.focusMode?.includes?.("continuous")) apply({ focusMode: "continuous" });
        if (capabilities.zoom) apply({ zoom: Math.min(capabilities.zoom.max, Math.max(capabilities.zoom.min, DEFAULT_ZOOM)) });
        const focusModes = capabilities.focusMode || [];
        setTools({ torch: Boolean(capabilities.torch), torchOn: false, tip: offerTip, focus: Boolean(capabilities.pointsOfInterest) || focusModes.includes("single-shot"), continuous: focusModes.includes("continuous") });
        video.current.srcObject = opened;
        await video.current.play().catch(() => {});
        if (stale()) { abandon(); return; }
        decoderStop = await startDecoder(video.current, code => onCodeRef.current(code), { getRegion: () => (mode === "qr" ? null : aimRegion(video.current, aim.current)), onEngine: engine => trackEvent(`scan_engine_${engine}`), mode });
        if (stale()) { abandon(); return; }
        stop = decoderStop; setCamera("on");
      } catch (failure) {
        if (stale()) { abandon(); return; }
        release();
        setCamera(failure?.name === "NotAllowedError" || failure?.name === "SecurityError" ? "refused" : "none");
      }
    }
    const visibility = () => { if (document.hidden) release(); else if (!stream && !gone) open(); };
    document.addEventListener("visibilitychange", visibility);
    open();
    return () => { gone = true; document.removeEventListener("visibilitychange", visibility); release(); };
  }, [enabled, mode]);
  const toggleTorch = () => setTools(current => {
    const torchOn = !current.torchOn;
    Promise.resolve(track.current?.applyConstraints?.({ advanced: [{ torch: torchOn }] })).catch(() => {});
    return { ...current, torchOn };
  });
  const dismissTip = () => { markTipDone(); setTools(current => ({ ...current, tip: false })); };
  // Tap to focus: one focus at the tapped point, then back to continuous focus.
  const focusAt = (x, y) => {
    const found = track.current;
    if (!found) return;
    Promise.resolve(found.applyConstraints?.({ advanced: [{ focusMode: "single-shot", pointsOfInterest: [{ x, y }] }] })).catch(() => {});
    if (tools.continuous) setTimeout(() => { Promise.resolve(track.current?.applyConstraints?.({ advanced: [{ focusMode: "continuous" }] })).catch(() => {}); }, 2000);
  };
  return { video, aim, camera, tools, toggleTorch, dismissTip, focusAt };
}
