import { useSyncExternalStore } from "react";

// True from 900px, the approved desktop breakpoint: the next meeting and the vote sit in a right column beside This week and the tabs.
const QUERY = "(min-width: 900px)";
const subscribe = notify => { const media = window.matchMedia(QUERY); media.addEventListener("change", notify); return () => media.removeEventListener("change", notify); };
export const useWide = () => useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);
