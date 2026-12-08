import { useSyncExternalStore } from "react";

// Phone widths match the app's bottom-sheet breakpoint.
const QUERY = "(max-width: 700px)";
const subscribe = notify => { const media = window.matchMedia(QUERY); media.addEventListener("change", notify); return () => media.removeEventListener("change", notify); };
export const useIsPhone = () => useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);
