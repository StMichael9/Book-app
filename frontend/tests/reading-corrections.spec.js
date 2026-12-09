import { test as base, expect } from '@playwright/test';
import { installGenres } from "./support/genres.js";

// Synthetic accounts and attempt history only. These tests never call a real
// account, database, metadata provider or mail service.
const originalId = '11111111-1111-4111-8111-111111111111';
const olderId = '22222222-2222-4222-8222-222222222222';
const finished = (id, year) => ({ id, state: 'finished', started_on: `${year}-01-02`, ended_on: `${year}-02-03`,
  note: `Private note from ${year}`, reaction: 'liked', progress_value: 100, progress_unit: 'percent', total_pages: 200 });
const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { entry: { id: 101, book_id: null, book: null, private_title: 'A book with history', private_author: 'A reader',
      reading_state: 'finished', is_owned: true, is_wanted: true, version: 4 },
      attempts: [finished(originalId, 2025), finished(olderId, 2020)], requests: [], errors: [] };
    page.on('pageerror', error => state.errors.push(error.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === "https://covers.openlibrary.org") return route.abort(); // cover art in the book snapshot; never a data request
      if (url.origin !== new URL(baseURL).origin) { state.errors.push('Unexpected external request'); return route.abort(); }
      if (!url.pathname.startsWith('/test-api/')) return route.continue();
      const path = url.pathname.slice(9), method = request.method();
      const body = ['POST','PUT','PATCH','DELETE'].includes(method) ? request.postDataJSON() : null;
      state.requests.push({ path, method, body });
      const reply = json => route.fulfill({ status: 200, json });
      const current = () => state.attempts.find(item => ['reading','paused'].includes(item.state)) || state.attempts[0] || null;
      // What the app is shown when it asks. A test that changes the library behind the app's back sets seenEntry first, so no background refresh
      // (which the app does after its own writes) can hand the app the new version before the click: the app stays stale, as the test means it to.
      const seen = () => state.seenEntry || state.entry;
      if (path === '/auth/refresh') return reply({});
      if (path === '/me/reading-capabilities') return reply({ enabled: true, writable: !state.readOnly, contract_version: 1,
        features: { reading_actions: true, private_context: true, privacy_controls: true, library_import: true } });
      if (path === '/me/books' || path === '/me/preferences') return reply([]);
      if (path === '/me/library') {
        // Model the lead's current/latest-state contract, not historical membership.
        const readingState = current()?.state || null, facet = url.searchParams.get('facet') || 'all';
        const counts = { all: 1, owned: Number(state.entry.is_owned), want: Number(state.entry.is_wanted) };
        for (const value of ['reading', 'paused', 'finished', 'dnf']) counts[value] = Number(readingState === value);
        return reply({ items: counts[facet] ? [{ ...seen(), reading_state: readingState }] : [], total: counts[facet] || 0, counts, next_cursor: null });
      }
      if (path === '/me/library/101/reading') return reply({ entry: seen(), current_attempt: current(), editions: [], imported_sources_count: 0 });
      if (path === '/me/library/101/attempts') return reply({ items: state.attempts, next_cursor: null });
      if (path.startsWith('/me/reading-attempts/')) {
        const id = path.split('/').at(-1), selected = state.attempts.find(x=>x.id===id);
        if (method === 'GET') return selected ? reply({ entry: seen(), attempt: selected }) : route.fulfill({ status: 404, json: {} });
        if (state.holdWrite) await state.holdWrite;
        if (state.failWrite) return route.fulfill({ status: 503, json: { detail: 'Could not confirm the change.' } });
        if (body.expected_version !== state.entry.version) return route.fulfill({ status: 409, json: { detail: 'Your library changed. Reload before trying again.' } });
        if (method === 'PATCH') {
          if (body.state === 'reading' && state.attempts.some(x=>x.id!==id && ['reading','paused'].includes(x.state))) return route.fulfill({ status: 409, json: { detail: 'Another reading is active.' } });
          const { expected_version: _version, ...changes } = body;
          if (['finished', 'dnf'].includes(body.state)) changes.ended_on = selected.ended_on || '2026-10-21';
          Object.assign(selected, changes, body.state === 'reading' ? { ended_on: null } : {});
          state.entry.version++;
        } else if (method === 'PUT') {
          if (state.attempts.some(x=>['reading','paused'].includes(x.state))) return route.fulfill({ status: 409, json: { detail: 'Another reading is active.' } });
          state.attempts.unshift({ id, state: 'reading', started_on: '2026-10-21', ended_on: null, note: null, reaction: null, progress_value: null, progress_unit: null });
          state.entry.is_wanted = false; state.entry.version++;
        } else if (method === 'DELETE') { state.attempts = state.attempts.filter(x=>x.id!==id); state.entry.version++; }
        state.entry.reading_state = current()?.state || null;
        return reply(method === 'DELETE' ? state.entry : { entry: state.entry, attempt: current() });
      }
      if (route.request().method() === "GET" && /^\/me\/(home|library|library\/\d+\/reading)$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } }); // account pages prefetched in the background, not part of this fixture
      if (/^\/(books|me\/library)\/\d+\/description$/.test(path) || /^\/me\/library-imports\/[^/]+\/enrichment$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } });
      if (path === "/me/profile") return route.fulfill({ status: 200, json: { display_name: null, bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 } });
      if (path === "/me/stats") return route.fulfill({ status: 200, json: { year: 2026, books_finished: 0, pages_read: 0, by_month: Array(12).fill(0), top_genres: [], biggest_month: null } });
      if (path === "/me/lists") return route.fulfill({ status: 200, json: [] });
      if (path === "/me/loans" && route.request().method() === "GET") return route.fulfill({ status: 200, json: { items: [] } }); // My Books and Home ask for open loans; none here
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      state.errors.push(`Unhandled ${method} ${path}`);
      return route.fulfill({ status: 500, json: {} });
    });
    await installGenres(page, state);
    await provide(state);
    expect(state.errors).toEqual([]);
  },
});

// "Read it again" and "Mark as reading" are items of the page's ⋯ menu (above Remove from My Books); this opens it and returns the item.
const item = async (page, name) => {
  const trigger = page.locator('.bvr-bar').getByRole('button', { name: /^Options for/ });
  // Wait for the page to draw its Options button (a read-only page has none) before opening the menu.
  await trigger.waitFor({ timeout: 10_000 }).catch(() => {});
  if (await trigger.count() && (await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  // A popover menu on a desktop; on a phone the same items are rows in a sheet.
  return page.getByRole('menuitem', { name, exact: true }).or(page.getByRole('dialog').getByRole('button', { name, exact: true }));
};
const writes = app => app.requests.filter(x => ['PUT','PATCH','DELETE'].includes(x.method));

for (const width of [390, 1440]) test(`Mark as reading reopens the same record without creating a reread at ${width}px`, async ({ page, app }) => {
  await page.setViewportSize({ width, height: 900 });
  const before = structuredClone(app.attempts);
  await page.goto('/my-books/101');
  await expect((await item(page, 'Mark as reading'))).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `/tmp/bookvane-current-status-finished-${width}.png`, fullPage: true });
  const mark = (await item(page, 'Mark as reading'));
  // A finished book has no primary action: undo is a quiet inline link, rereading a secondary choice.
  // Mark as reading lives in the Options menu now.
  await expect((await item(page, 'Read it again'))).toBeVisible();
  await expect(page.locator('.bvr-main .bvb-btn--primary')).toHaveCount(0);
  await mark.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.bvr-state')).toHaveText('Reading');
  await expect(page.locator('.bvr-state')).toBeFocused();
  expect(writes(app)).toEqual([{ path: `/me/reading-attempts/${originalId}`, method: 'PATCH', body: { expected_version: 4, state: 'reading' } }]);
  expect(app.attempts).toHaveLength(2);
  expect(app.attempts[0]).toEqual({ ...before[0], state: 'reading', ended_on: null });
  expect(app.attempts[1]).toEqual(before[1]);
  expect(app.entry).toMatchObject({ id: 101, is_owned: true, is_wanted: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('reread requires explicit confirmation; Cancel and Escape make no writes and restore focus', async ({ page, app }) => {
  await page.goto('/my-books/101');
  // Read it again is in the Options menu; closing its dialog hands focus back to the Options button.
  const options = page.locator('.bvr-bar').getByRole('button', { name: /^Options for/ });
  await (await item(page, 'Read it again')).click();
  await expect(page.getByRole('dialog', { name: 'Start a new reading?' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Start a new reading?' })).toHaveCount(0);
  await expect(options).toBeFocused();
  expect(writes(app)).toHaveLength(0);
  await (await item(page, 'Read it again')).click(); await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Start a new reading?' })).toHaveCount(0);
  await expect(options).toBeFocused();
  expect(writes(app)).toHaveLength(0);
  const before = structuredClone(app.attempts);
  await (await item(page, 'Read it again')).click();
  await page.getByRole('button', { name: 'Start a new reading', exact: true }).click();
  await expect(page.locator('.bvr-state')).toHaveText('Reading');
  expect(writes(app)).toHaveLength(1);
  expect(writes(app)[0]).toMatchObject({ method: 'PUT', body: { entry_id: 101, expected_version: 4, state: 'reading' } });
  expect(app.attempts.slice(1)).toEqual(before);
  expect(app.attempts[0].id).not.toBe(originalId);
  expect(app.entry).toMatchObject({ id: 101, is_owned: true, is_wanted: false });
});

test('mistaken active reread can be explicitly removed, then previous reading continued without losing older history', async ({ page, app }) => {
  const activeId = '33333333-3333-4333-8333-333333333333';
  const previous = structuredClone(app.attempts);
  app.attempts.unshift({ ...finished(activeId, 2026), state: 'reading', ended_on: null });
  app.entry.reading_state = 'reading';
  await page.setViewportSize({ width: 320, height: 750 });
  await page.goto('/my-books/101');
  await page.getByRole('button', { name: 'Details, editions, page count' }).click();
  await page.getByRole('button', { name: 'Delete this reading', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Your saved book, Want to read and Owned marks, save reason and other readings will stay.');
  await page.getByRole('button', { name: 'Keep it', exact: true }).click();
  expect(writes(app)).toHaveLength(0);
  // Keep it closes both sheets, so open About again.
  await page.getByRole('button', { name: 'Details, editions, page count' }).click();
  await page.getByRole('button', { name: 'Delete this reading', exact: true }).click();
  // The final, irreversible confirmation is styled as destructive.
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Delete this reading', exact: true })).toHaveClass(/danger/);
  await page.getByRole('dialog').getByRole('button', { name: 'Delete this reading', exact: true }).click();
  await expect((await item(page, 'Mark as reading'))).toBeVisible();
  expect(app.attempts).toEqual(previous);
  await (await item(page, 'Mark as reading')).click();
  await expect(page.locator('.bvr-state')).toHaveText('Reading');
  expect(writes(app).map(x=>[x.method,x.path])).toEqual([['DELETE',`/me/reading-attempts/${activeId}`],['PATCH',`/me/reading-attempts/${originalId}`]]);
  expect(app.attempts).toHaveLength(2);
  expect(app.attempts[1]).toEqual(previous[1]);
  expect(app.entry).toMatchObject({ id: 101, is_owned: true, is_wanted: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('current Reading entry is absent from Finished while earlier finishes remain inside the book', async ({ page, app }) => {
  app.entry.reading_state = 'reading';
  app.attempts.unshift({ ...finished('active', 2026), state: 'reading', ended_on: null });
  await page.goto('/my-books?status=finished');
  await expect(page.getByText('Earlier readings are kept in each book’s Reading history.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No finished books yet.', exact: true })).toBeVisible();
  await expect(page.locator('.bv-personal-book')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Finished/ })).toHaveText(/Finished\s*0/);
  await page.getByRole('button', { name: /^Reading/ }).click();
  await expect(page.locator('.bv-personal-book')).toHaveCount(1);
  await expect(page.locator('.bv-personal-book-state').getByText('Reading', { exact: true })).toBeVisible();
  await expect(page.getByText(/Finished before|Stopped before|also appear in Reading/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Import books', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'A book with history', exact: true }).click();
  const journal = page.getByRole('region', { name: 'Your reading' });
  await expect(journal.getByRole('listitem')).toHaveCount(3); // the reaction is its own row now, no longer a line here
  await expect(journal).toContainText('Read before: 2020, finished');
  expect(writes(app)).toHaveLength(0);
});

test('failed or stale reread retains visible history and captured version rather than rebasing', async ({ page, app }) => {
  await page.goto('/my-books/101');
  await (await item(page, 'Read it again')).click();
  app.seenEntry = { ...app.entry }; // the app keeps the version it has seen
  app.entry.version++;
  await page.getByRole('button', { name: 'Start a new reading', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  expect(app.attempts).toHaveLength(2);
  await page.getByRole('button', { name: 'Start a new reading', exact: true }).click();
  await expect.poll(()=>writes(app).length).toBe(2);
  expect(writes(app).every(x=>x.body.expected_version===4)).toBe(true);
  expect(writes(app)[0].path).toBe(writes(app)[1].path);
});

test('read-only workspace cannot reopen, reread or delete', async ({ page, app }) => {
  app.readOnly = true;
  await page.goto('/my-books/101');
  await expect(page.locator('.bvr-state')).toHaveText('Finished');
  await expect((await item(page, 'Mark as reading'))).toHaveCount(0);
  await expect((await item(page, 'Read it again'))).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete this reading' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Edit:/ })).toHaveCount(0);
  expect(writes(app)).toHaveLength(0);
});


test('a historical finished record cannot be reopened while another reading is active', async ({ page, app }) => {
  app.attempts.unshift({ ...finished('active', 2026), state: 'reading', ended_on: null });
  app.entry.reading_state = 'reading';
  await page.goto('/my-books/101');
  await page.getByRole('button', { name: /Read before: 2025/ }).click();
  await expect(page.getByRole('heading', { name: 'Selected reading' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reopen selected reading' })).toHaveCount(0);
  expect(writes(app)).toHaveLength(0);
});

test('failed Mark as reading retains the finished record, flags and full history', async ({ page, app }) => {
  app.failWrite = true;
  const before = structuredClone(app.attempts);
  await page.goto('/my-books/101');
  await (await item(page, 'Mark as reading')).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('.bvr-state')).toHaveText('Finished');
  expect(app.attempts).toEqual(before);
  expect(writes(app)).toHaveLength(1);
  expect(app.entry).toMatchObject({ is_owned: true, is_wanted: true, version: 4 });
});

test('pending reread cannot be dismissed or sent twice', async ({ page, app }) => {
  let release;
  app.holdWrite = new Promise(resolve => { release = resolve; });
  await page.goto('/my-books/101');
  await (await item(page, 'Read it again')).click();
  await page.getByRole('button', { name: 'Start a new reading', exact: true }).click();
  await expect.poll(()=>writes(app).length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Starting…', exact: true })).toBeDisabled();
  release();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes(app)).toHaveLength(1);
  expect(app.attempts).toHaveLength(3);
});

for (const width of [390, 1440]) test(`same book Finish → Mark as reading updates status views without another record at ${width}px`, async ({ page, app }) => {
  await page.setViewportSize({ width, height: 900 });
  app.attempts[0].state = 'reading'; app.attempts[0].ended_on = null;
  app.entry.reading_state = 'reading';
  const original = structuredClone(app.attempts);
  await page.goto('/my-books/101');
  await page.getByRole('button', { name: 'Finish book', exact: true }).click();
  await expect(page.locator('.bvr-state')).toHaveText('Finished');
  await page.getByRole('link', { name: 'Back to My Books', exact: true }).click();
  await page.getByRole('button', { name: /^Finished/ }).click();
  await expect(page.locator('.bv-personal-book')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Finished/ })).toHaveText(/Finished\s*1/);
  await expect(page.getByRole('button', { name: /^Reading/ })).toHaveText(/Reading\s*0/);
  await page.getByRole('link', { name: 'A book with history', exact: true }).click();
  const mark = (await item(page, 'Mark as reading'));
  // Mark as reading lives in the Options menu now.
  await mark.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.bvr-state')).toBeFocused();
  await expect((await item(page, 'Mark as reading'))).toHaveCount(0);
  await page.keyboard.press('Escape'); // close the Options menu again
  await page.getByRole('link', { name: 'Back to My Books', exact: true }).click();
  await expect(page).toHaveURL(/status=finished/);
  await expect(page.getByRole('heading', { name: 'No finished books yet.', exact: true })).toBeVisible();
  await expect(page.locator('.bv-personal-book')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Finished/ })).toHaveText(/Finished\s*0/);
  await expect(page.getByRole('button', { name: /^Reading/ })).toHaveText(/Reading\s*1/);
  await page.getByRole('button', { name: /^Reading/ }).click();
  await expect(page.locator('.bv-personal-book')).toHaveCount(1);
  await expect(page.locator('.bv-personal-book-state').getByText('Reading', { exact: true })).toBeVisible();
  await expect(page.getByText(/Finished before|Stopped before|also appear in Reading/)).toHaveCount(0);
  await page.getByRole('link', { name: 'A book with history', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Your reading' }).getByRole('listitem')).toHaveCount(2);
  expect(app.attempts[0]).toEqual(original[0]);
  expect(app.attempts[1]).toEqual(original[1]);
  expect(app.entry).toMatchObject({ id: 101, is_owned: true, is_wanted: true });
  expect(writes(app)).toEqual([
    { path: `/me/reading-attempts/${originalId}`, method: 'PATCH', body: { expected_version: 4, state: 'finished', ended_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } },
    { path: `/me/reading-attempts/${originalId}`, method: 'PATCH', body: { expected_version: 5, state: 'reading' } },
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('latest stopped reading uses the same primary action without reviving Finished membership', async ({ page, app }) => {
  app.attempts[0].state = 'dnf'; app.entry.reading_state = 'dnf';
  const original = structuredClone(app.attempts);
  await page.goto('/my-books?status=dnf');
  await expect(page.locator('.bv-personal-book')).toHaveCount(1);
  await expect(page.locator('.bv-personal-book-state').getByText('Stopped', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Finished/ })).toHaveText(/Finished\s*0/);
  await page.getByRole('link', { name: 'A book with history', exact: true }).click();
  const mark = (await item(page, 'Mark as reading'));
  // Mark as reading lives in the Options menu now.
  await mark.click();
  await expect(page.locator('.bvr-state')).toHaveText('Reading');
  expect(app.attempts).toHaveLength(2);
  expect(app.attempts[0]).toEqual({ ...original[0], state: 'reading', ended_on: null });
  expect(app.attempts[1]).toEqual(original[1]);
  expect(writes(app)).toEqual([{ path: `/me/reading-attempts/${originalId}`, method: 'PATCH', body: { expected_version: 4, state: 'reading' } }]);
});

test('stale Mark as reading does not retry or silently create a reread', async ({ page, app }) => {
  await page.goto('/my-books/101');
  const mark = (await item(page, 'Mark as reading'));
  await expect(mark).toBeVisible();
  app.seenEntry = { ...app.entry }; // the app keeps the version it has seen
  app.entry.version++;
  await mark.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('.bvr-state')).toHaveText('Finished');
  expect(app.attempts).toHaveLength(2);
  expect(app.attempts[0].state).toBe('finished');
  expect(writes(app)).toEqual([{ path: `/me/reading-attempts/${originalId}`, method: 'PATCH', body: { expected_version: 4, state: 'reading' } }]);
});

// Finish and Stop are single clicks; the page's ⋯ menu then offers an immediate undo on the same attempt.
for (const [action, heading, _prompt, open] of [
  ['Finish book', 'How was it?', 'Finished by mistake?', null],
  ['Stop reading this book', 'How was it?', 'Stopped by mistake?', 'About this book'],
]) test(`undo right after "${action}" returns the same attempt to reading without new records`, async ({ page, app }) => {
  app.attempts[0].state = 'reading'; app.attempts[0].ended_on = null;
  app.entry.reading_state = 'reading';
  const original = structuredClone(app.attempts);
  await page.goto('/my-books/101');
  if (open) await page.getByRole('button', { name: 'Details, editions, page count' }).click();
  await page.getByRole('button', { name: action, exact: true }).click();
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeFocused();
  await (await item(page, 'Mark as reading')).click();
  await expect(page.locator('.bvr-state')).toBeFocused();
  await expect(page.locator('.bvr-state')).toHaveText('Reading');
  expect(app.attempts).toHaveLength(2);
  expect(app.attempts[0].id).toBe(originalId);
  expect(app.attempts[0].state).toBe('reading');
  expect(app.attempts[1]).toEqual(original[1]);
  const patches = writes(app).filter(write => write.method === 'PATCH');
  expect(patches.map(write => [write.path, write.body.state])).toEqual([
    [`/me/reading-attempts/${originalId}`, action === 'Finish book' ? 'finished' : 'dnf'],
    [`/me/reading-attempts/${originalId}`, 'reading'],
  ]);
});

test('a stale undo from the finish moment shows the conflict and keeps the finish', async ({ page, app }) => {
  app.attempts[0].state = 'reading'; app.attempts[0].ended_on = null;
  app.entry.reading_state = 'reading';
  await page.goto('/my-books/101');
  await page.getByRole('button', { name: 'Finish book', exact: true }).click();
  await expect((await item(page, 'Mark as reading'))).toBeEnabled();
  app.seenEntry = { ...app.entry }; // the app keeps the version it has seen
  app.entry.version++;
  await (await item(page, 'Mark as reading')).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('.bvr-state')).toHaveText('Finished');
  expect(app.attempts[0].state).toBe('finished');
  expect(writes(app).filter(write => write.method === 'PATCH' && write.body.state === 'reading')).toHaveLength(1);
});
