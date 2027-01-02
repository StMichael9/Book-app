import { clearRequestCache, dropPrivateRequests } from "./requestCache.js";

const isDev = typeof import.meta !== "undefined" && import.meta.env?.DEV;

const DEFAULT_API_BASE_URL = isDev
  ? "http://localhost:8000"
  : "https://api.bookvane.me";

export const API_BASE_URL =
  (typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE_URL) ||
  DEFAULT_API_BASE_URL;

let refreshPromise = null;
let serviceDown = false;

// The site stays up when the API or its database is down, so tell the shell once per change and
// let it show the calm "trouble on our end" banner. A reader without internet is not our outage.
function setServiceDown(down) {
  if (down === serviceDown) return;
  if (down && typeof navigator !== "undefined" && navigator.onLine === false) return;
  serviceDown = down;
  window.dispatchEvent(new Event(down ? "bookvane:unavailable" : "bookvane:available"));
}

export function isServiceDown() {
  return serviceDown;
}

// Asks the API whether it can reach the database again; the banner calls this while it is shown.
export async function checkService() {
  try {
    const response = await fetch(`${API_BASE_URL}/health`, { cache: "no-store" });
    setServiceDown(!response.ok);
  } catch {
    setServiceDown(true);
  }
  return !serviceDown;
}
// POSTs that only read or only record a visit, so they do not count as changes to the reader's data.
const NOT_WRITES = new Set(["/me/library/lookup", "/events", "/books/resolve"]);
// A change the reader made did not reach us because of our side: counted for the admin page (problems.js). A reader without internet,
// a refused value or the sign-in calls are not that.
function noteFailedSave(method, path) {
  if (method === "GET" || method === "HEAD" || NOT_WRITES.has(path.split("?")[0]) || path.startsWith("/auth/") || typeof window === "undefined") return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  window.dispatchEvent(new Event("bookvane:save-failed"));
}
let sessionChanges = 0;
let sessionEpoch = 0;
let speculativeCalls = 0;
let speculativeWindows = 0;

// Requests a returning reader's page starts together with the account check (api/earlyStart.js) may meet an expired session.
// The account check itself decides what that means for the reader, so these do not announce the expiry a second time.
// Call apiRequest synchronously inside `load`: that is where the marker is read.
export function asSpeculative(load) {
  speculativeCalls += 1;
  try { return load(); } finally { speculativeCalls -= 1; }
}

// The sturdier half of the marker: while the startup account check is under way no page that needs an account is shown, so any
// request that meets a 401 in that time is one of the early ones, even if its loader awaited something before calling apiRequest.
// The window closes once the check and its handlers have finished.
export function speculativeUntil(settled) {
  speculativeWindows += 1;
  const close = () => { speculativeWindows -= 1; };
  Promise.resolve(settled).then(close, close);
}

export function refreshSession() {
  if (!refreshPromise) {
    // Allow Render's free-service wake-up, but never hold the account check
    // forever. Keep one in-flight rotation so retry/login cannot race cookies.
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 90_000);
    refreshPromise = apiRequest("/auth/refresh", {
      method: "POST",
      skipRefresh: true,
      signal: controller.signal,
    }).catch(error => {
      if (error.name === "AbortError") throw new Error("The account check timed out. Please try again.");
      throw error;
    }).finally(() => {
      clearTimeout(deadline);
      refreshPromise = null;
    });
  }

  return refreshPromise;
}

// Set the guard before waiting, so an unrelated 401 cannot start another
// rotation between the completed refresh and login/logout's cookie response.
export async function withSessionChange(change) {
  sessionEpoch += 1;
  sessionChanges += 1;
  try {
    await refreshPromise?.catch(() => {});
    return await change();
  } finally {
    sessionChanges -= 1;
  }
}

export async function apiRequest(path, options = {}) {
  const epoch = sessionEpoch;
  // `quiet`: a background request (search suggestions) that must neither raise nor clear the "trouble on our end" banner.
  const { skipRefresh = false, responseType, quiet = false, speculative = speculativeCalls > 0 || speculativeWindows > 0, ...requestOptions } = options;
  const url = `${API_BASE_URL}${path}`;
  const method = String(requestOptions.method || "GET").toUpperCase();

  let response;
  try {
    response = await fetch(url, {
      credentials: "include",
      headers: {
        ...(requestOptions.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(requestOptions.headers || {}),
      },
      ...requestOptions,
    });
  } catch (error) {
    // Render's own 502 page carries no CORS headers, so an outage reaches the browser as a network error.
    if (error.name !== "AbortError" && !quiet) setServiceDown(true);
    if (error.name !== "AbortError") noteFailedSave(method, path);
    throw error;
  }
  if (!quiet) setServiceDown([502, 503, 504].includes(response.status));
  // A 401 means the session behind every kept answer is in doubt: nothing cached may be shown again until it is asked for afresh.
  // Early (speculative) requests are exempt: they expect a 401 after a quiet spell, and the account check that follows decides.
  if (response.status === 401 && !speculative) clearRequestCache();
  // A write of the reader's own data (GET and the read-only lookup aside) makes every private answer kept so far out of date.
  if (response.status >= 500) noteFailedSave(method, path);
  if (response.ok && method !== "GET" && method !== "HEAD" && !NOT_WRITES.has(path.split("?")[0]) && !path.startsWith("/auth/")) dropPrivateRequests();

  if (response.status === 401 && !skipRefresh && path !== "/auth/refresh" && sessionChanges === 0 && epoch === sessionEpoch) {
    let refreshed = false;
    try {
      await refreshSession();
      refreshed = true;
    } catch (error) {
      // A network outage does not prove a session is invalid. Preserve the
      // account state and let the failed operation show its existing retry UI.
      if (error.status !== 401) throw error;
      if (!speculative && epoch === sessionEpoch && sessionChanges === 0) window.dispatchEvent(new Event("bookvane:session-expired"));
    }
    if (refreshed && epoch === sessionEpoch && sessionChanges === 0) {
      return apiRequest(path, { ...requestOptions, responseType, quiet, skipRefresh: true, speculative });
    }
  }

  if (!response.ok) {
    let detail = "";
    try {
      const errorPayload = await response.json();
      detail = errorPayload?.detail || "";
    } catch {
      detail = "";
    }

    const message = typeof detail === "string" ? detail : detail?.message;
    const error = new Error(message || `Request failed (${response.status})`);
    error.status = response.status;
    error.detail = detail;
    throw error;
  }

  if (responseType === "response") return response;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
