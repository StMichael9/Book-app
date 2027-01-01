import { API_BASE_URL } from "./api/client.js";

// Tells the admin page's problem list that something went wrong for a reader: a page crashed, a save failed or a page took over two
// seconds to show. Only the kind and a fixed name for the page are sent: never an address, an id, what was typed or who it was.
export const SLOW_AFTER = 2000;
const MAX_REPORTS = 20; // per visit, so one broken page cannot flood the list
const PLACES = { "": "landing", home: "home", browse: "discover", discover: "discover", book: "book", author: "author", authors: "author", clubs: "clubs", c: "club", u: "profile", profile: "profile",
  welcome: "settings", preferences: "settings", settings: "settings", "my-data": "settings", login: "sign_in", register: "sign_in", "forgot-password": "sign_in", "reset-password": "sign_in",
  "reading-life": "reading_life", pricing: "plans", admin: "admin" };
const STILL_LOADING = ".bvb-loading, .bvb-blank, .bv-skeleton, section[aria-busy=\"true\"]";

export function placeOf(pathname) {
  const [first = "", second] = String(pathname).split("/").filter(Boolean);
  if (first === "my-books") return !second ? "my_books" : second === "import" ? "import" : "reading";
  if (first === "clubs" && second) return "club";
  return Object.hasOwn(PLACES, first) ? PLACES[first] : "other";
}

let sent = 0;
const waiting = []; // reports the server could not take; they go once it answers again

function send(report) {
  // credentials: "omit" keeps the reader's cookies off every report.
  return fetch(`${API_BASE_URL}/events`, { method: "POST", body: JSON.stringify(report), keepalive: true, credentials: "omit", headers: { "Content-Type": "text/plain" } });
}

export function reportProblem(kind, place = placeOf(window.location.pathname)) {
  try {
    if (sent >= MAX_REPORTS || place === "admin") return;
    sent += 1;
    const report = { name: "problem", kind, place };
    send(report).catch(() => waiting.push(report));
  } catch { /* Reporting must never get in the reader's way. */ }
}

// A page still shows a placeholder on the visible part of the screen.
function stillLoading() {
  const main = document.getElementById("bv-main");
  if (!main) return true;
  return [...main.querySelectorAll(STILL_LOADING)].some(node => { const box = node.getBoundingClientRect(); return box.height > 0 && box.top < window.innerHeight && box.bottom > 0; });
}

let opened = false;

// Called when a page opens: two seconds later (from the start of the visit for the first page) it is either showing or counted as slow.
// Once the reader uses a page that is showing, it has opened: what loads after that is their own doing, such as an import they started.
// A tab in the background, or a reader without internet, says nothing about our speed and is left out. Returns a way to stop.
export function watchOpening(pathname) {
  const place = placeOf(pathname), elapsed = opened ? 0 : performance.now();
  const startedHidden = !opened && performance.getEntriesByType?.("visibility-state").some(entry => entry.name === "hidden");
  opened = true;
  if (startedHidden || document.visibilityState === "hidden") return () => {};
  const USES = ["pointerdown", "keydown", "change"];
  const stop = () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", stop);
    for (const use of USES) document.removeEventListener(use, onUse, true);
  };
  const onUse = () => { if (!stillLoading()) stop(); };
  const timer = setTimeout(() => {
    stop();
    if (navigator.onLine !== false && (elapsed > SLOW_AFTER || stillLoading())) reportProblem("slow", place);
  }, Math.max(0, SLOW_AFTER - elapsed));
  document.addEventListener("visibilitychange", stop);
  for (const use of USES) document.addEventListener(use, onUse, true);
  return stop;
}

export function installProblemReports() {
  window.addEventListener("bookvane:save-failed", () => reportProblem("save_failed"));
  window.addEventListener("bookvane:available", () => { for (const report of waiting.splice(0)) send(report).catch(() => {}); });
}
