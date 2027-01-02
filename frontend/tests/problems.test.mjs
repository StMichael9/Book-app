import test from "node:test";
import assert from "node:assert/strict";

// Native Node tests of what the admin page's problem list is told. Run with: node --test tests/problems.test.mjs
function browser({ status = 200, online = true, down = false } = {}) {
  const state = { status, down, reports: [] };
  globalThis.window = Object.assign(new EventTarget(), { location: { pathname: "/my-books" } });
  Object.defineProperty(globalThis, "navigator", { value: { onLine: online }, configurable: true });
  globalThis.fetch = async (url, options = {}) => {
    if (state.down) throw new TypeError("Failed to fetch");
    if (String(url).endsWith("/events")) { state.reports.push({ ...JSON.parse(options.body), credentials: options.credentials }); return new Response(null, { status: 204 }); }
    return new Response("{}", { status: state.status });
  };
  return state;
}
const load = async () => {
  const problems = await import(`../src/problems.js?case=${crypto.randomUUID()}`);
  problems.installProblemReports();
  return { ...problems, ...await import("../src/api/client.js") };
};
const quiet = () => new Promise(done => setTimeout(done, 5));

test("a place is a fixed name: no id, token or reader's name can come through", async () => {
  browser();
  const { placeOf } = await load();
  const places = ["/", "/home", "/my-books", "/my-books/42", "/my-books/import", "/clubs", "/clubs/9", "/c/secret-token", "/u/someone", "/book/7/a-title", "/constructor", "/reset-password"].map(placeOf);
  assert.deepEqual(places, ["landing", "home", "my_books", "reading", "import", "clubs", "club", "club", "profile", "book", "other", "sign_in"]);
});

test("a save that fails on our side is counted once; a refused value, a read, a lookup or a sign-in call is not", async () => {
  const state = browser({ status: 422 });
  const { apiRequest } = await load();
  const post = path => apiRequest(path, { method: "POST", body: "{}" }).catch(() => {});
  await post("/me/library"); await quiet();
  state.status = 500;
  await apiRequest("/me/home").catch(() => {}); await post("/me/library/lookup"); await post("/auth/login"); await quiet();
  assert.deepEqual(state.reports, []);
  await post("/me/library?x=secret"); await quiet();
  assert.deepEqual(state.reports, [{ name: "problem", kind: "save_failed", place: "my_books", credentials: "omit" }]);
});

test("a reader without internet is not our problem", async () => {
  const state = browser({ online: false, down: true });
  const { apiRequest } = await load();
  await apiRequest("/me/library", { method: "POST", body: "{}" }).catch(() => {}); await quiet();
  state.down = false;
  window.dispatchEvent(new Event("bookvane:available")); await quiet();
  assert.deepEqual(state.reports, []);
});

test("a report the server cannot take goes once it answers again", async () => {
  const state = browser({ down: true });
  const { reportProblem } = await load();
  reportProblem("crash"); await quiet();
  state.down = false;
  window.dispatchEvent(new Event("bookvane:available")); await quiet();
  window.dispatchEvent(new Event("bookvane:available")); await quiet();
  assert.equal(state.reports.length, 1);
});

test("one visit sends at most twenty reports, and the admin page reports nothing about itself", async () => {
  const state = browser();
  const { reportProblem } = await load();
  reportProblem("crash", "admin");
  for (let index = 0; index < 30; index += 1) reportProblem("crash", "club");
  await quiet();
  assert.equal(state.reports.length, 20);
});
