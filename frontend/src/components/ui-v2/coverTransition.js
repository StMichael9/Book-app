import { flushSync } from "react-dom";

// The one gentle motion (refresh D, mock 2, approved by Michael 6 Dec 2026): tapping a book card carries its cover to its place on the
// book page with a View Transition; the rest of the page cross-fades. Phones use the iOS-style spring (mock 8). Nothing happens, and the
// link works as it always has, when the browser has no View Transitions, the reader asks for reduced motion, or the click opens a new tab.
const NAME = "bv-book-cover";

export function coverTransition(event, navigate, to, state) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (typeof document === "undefined" || typeof document.startViewTransition !== "function") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const cover = event.currentTarget.closest(".bv-book-card, .bvb-card")?.querySelector(".bv-cover");
  if (!cover) return;
  event.preventDefault();
  // Only the tapped cover carries the name on the way out; the book page's cover takes it on the way in (CSS, under .bv-vt-cover).
  cover.style.viewTransitionName = NAME;
  const root = document.documentElement;
  root.classList.add("bv-vt-cover");
  const transition = document.startViewTransition(() => flushSync(() => navigate(to, { state })));
  const done = () => { cover.style.viewTransitionName = ""; root.classList.remove("bv-vt-cover"); };
  transition.finished.then(done, done);
}
