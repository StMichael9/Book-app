import { useEffect } from "react";
import { getBooks } from "../../api/books.js";
import { getUpNext } from "../../api/home.js";
import { homeKeys, loadHomeShelf } from "../../api/earlyStart.js";
import { prefetchWhenIdle } from "../../api/prefetchQueue.js";
import { getStats } from "../../api/profile.js";
import { getReadingHome } from "../../api/reading.js";
import { getForYou } from "../../api/taste.js";
import { PAGE_SIZE, defaultLibraryState, libraryKey, loadLibraryPage } from "../reading/library/libraryQuery.js";
import { browseKey, browseRequestParams, browseScope, readBrowseQuery } from "./browseQuery.js";
import { catalogueResponse } from "./data.js";

// The pages this warms, and the only pages it runs from.
const MAIN_TABS = ["/home", "/my-books", "/browse"];

// How long a page is left to settle before the next likely pages are asked for.
const SETTLE_MS = 2000;

// The three main pages a signed-in reader moves between: Home's sections, My Books and Discover, each as a plain first visit
// would ask for it, under the very keys the pages use, so a tap on the tab paints at once. Only cheap reads: no search, no
// pagination, nothing that fans out per book. The page the reader is on is skipped, and only the three tabs ask for the others. prefetchWhenIdle waits for the browser to
// be idle, skips anything already kept or on its way, and does nothing when the reader has asked to save data.
export function preloadLikelyPages({ generation, revision, preferencesVersion, pathname }) {
  const path = pathname.replace(/\/+$/, "") || "/";
  // Only from one of the three tabs themselves: a flow (an import, a club, a sheet's page) is left alone.
  if (!MAIN_TABS.includes(path)) return;
  if (path !== "/home") {
    const keys = homeKeys(`${generation}:${revision}`);
    prefetchWhenIdle(keys.home, getReadingHome);
    prefetchWhenIdle(keys.shelf, () => loadHomeShelf().catch(() => null));
    prefetchWhenIdle(keys.stats, () => getStats().catch(() => null));
    prefetchWhenIdle(keys.pins, () => getUpNext().catch(() => null));
    prefetchWhenIdle(`for-you:${generation}`, () => getForYou(20));
  }
  if (path !== "/my-books") {
    const state = defaultLibraryState();
    prefetchWhenIdle(libraryKey(generation, state, revision), () => loadLibraryPage(state, "", PAGE_SIZE));
  }
  if (path !== "/browse") {
    const scope = browseScope(true, generation, preferencesVersion, 0);
    prefetchWhenIdle(browseKey(scope, "", preferencesVersion), async () => catalogueResponse(await getBooks(browseRequestParams(readBrowseQuery(new URLSearchParams(), true), scope))));
  }
}

// Signed-in readers with the reading pages only; a guest's visit never asks for anything ahead.
export function usePagePreload({ enabled, generation, revision, preferencesVersion, pathname }) {
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setTimeout(() => preloadLikelyPages({ generation, revision, preferencesVersion, pathname }), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [enabled, generation, revision, preferencesVersion, pathname]);
}
