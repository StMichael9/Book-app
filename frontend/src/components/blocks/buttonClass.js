// The class list of a block Button, shared by the button and the link.
export function buttonClass({ kind = "secondary", size = "default", tone, onBand = false, full = false, clear = false, className = "" }) {
  return ["bvb-btn", "bvb-tap", `bvb-btn--${kind}`, size === "compact" && "bvb-btn--compact", tone === "danger" && "bvb-btn--danger", onBand && "bvb-btn--on-band", full && "bvb-btn--full", clear && "is-clear", className].filter(Boolean).join(" ");
}
