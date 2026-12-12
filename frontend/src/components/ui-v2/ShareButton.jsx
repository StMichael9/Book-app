import { useEffect, useRef, useState } from "react";
import { Share2 } from "lucide-react";
import { Button } from "./primitives.jsx";

// The link carries ?ref=share so shares show up in the channel counts. Nothing personal is added to it.
function shareUrl(path) {
  const url = new URL(path, window.location.origin);
  url.searchParams.set("ref", "share");
  return url.toString();
}

const LABELS = { idle: "Share", copied: "Link copied", failed: "Couldn’t copy the link." };

// Opens the system share sheet where there is one; otherwise copies the link and says so for two seconds.
// `message` is "" until there is something to say ("Link copied" or "Couldn’t copy the link.").
export function useShare({ path, title, text }) {
  const [state, setState] = useState("idle");
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  function flash(next) {
    setState(next); clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }
  async function copy(url) {
    try { await navigator.clipboard.writeText(url); flash("copied"); } catch { flash("failed"); }
  }
  async function share() {
    const url = shareUrl(path);
    if (typeof navigator.share === "function") {
      try { await navigator.share({ title, text, url }); } catch (error) { if (error?.name !== "AbortError") await copy(url); }
      return;
    }
    await copy(url);
  }
  return { share, state, label: LABELS[state], message: state === "idle" ? "" : LABELS[state] };
}

export default function ShareButton({ path, title, text, className = "" }) {
  const { share, label, message } = useShare({ path, title, text });
  return <Button variant="quiet" className={`bv-share ${className}`.trim()} onClick={share}>
    <Share2 aria-hidden="true" size={18} strokeWidth={2} /><span>{label}</span>
    <span className="bv-sr-only" role="status" aria-live="polite">{message}</span></Button>;
}
