import assert from 'node:assert/strict';
import { connect, goHome, seedFixture, waitFor } from './harness.mjs';

const [, , port, , cdp] = process.argv;
const srv = 'http://127.0.0.1:' + port;
const admin = process.env.LB_UI_ADMIN;
const writer = process.env.LB_UI_WRITE;
await seedFixture(srv, admin, writer);
const browser = await connect(cdp);
const { ev, run } = browser;
const login = () => run("fetch('/pin',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'profile=dad'}).then(r=>r.status)");
const url = 'https://example.com/queued-recovery';
try {
  await goHome(browser, srv, login);
  await ev(
    "localStorage.setItem('lb-queue-dad', JSON.stringify([{at:Date.now(),gid:'tiles-1',ops:[],value:" +
    JSON.stringify({ id: 'queued-recovery', name: 'Original title', url, desc: 'Original notes', tags: ['Reading list'],
      urls: { wan: 'https://example.org/public' } }) + "}]));");
  await goHome(browser, srv, login);

  // Write another revision between the real replay GET and the real batch POST.
  const started = await ev(`{
    const originalFetch = window.fetch.bind(window);
    window.requestPaths = [];
    window.fetch = async (path, options) => {
      window.requestPaths.push(String(path));
      if (path !== '/api/v1/batch') return originalFetch(path, options);
      window.fetch = originalFetch;
      const before = JSON.parse(options.body);
      const other = await originalFetch(path, { ...options, body: JSON.stringify({
        profile:'dad', by:'web', expectedRev:before.expectedRev,
        ops:[{op:'set',path:'groups/tiles-1/items/it-tiles-1-1/name',value:'Concurrent edit'}],
      }) });
      window.concurrentStatus = other.status;
      if (!other.ok) throw new Error('Concurrent write failed: ' + other.status);
      const response = await originalFetch(path, options);
      window.replayStatus = response.status;
      return response;
    };
    document.querySelector('#lb-q').click();
    document.querySelector('#lb-queue > button').click();
    return JSON.stringify({ hidden: document.querySelector('#lb-sheet').hidden, queue: !!document.querySelector('#lb-queue'), requests: window.requestPaths });
  }`);
  assert.equal(JSON.parse(started).hidden, true, started);
  const conflicted = await waitFor(browser, `window.replayStatus === 409 &&
    JSON.parse(localStorage.getItem('lb-queue-dad'))[0]?.edit === true`);
  assert.ok(conflicted, 'The real 409 must leave the entry in the queue: ' + await run(`JSON.stringify({
    concurrent:window.concurrentStatus, replay:window.replayStatus, banner:document.querySelector('#lb-banner')?.textContent,
    queue:localStorage.getItem('lb-queue-dad'), url:location.href, requests:window.requestPaths,
    hidden:document.querySelector('#lb-sheet')?.hidden, box:!!document.querySelector('#lb-queue') })`) + ' ' + browser.errs.join('\n'));
  await ev(`document.querySelector('#lb-q').click();
    document.querySelector('#lb-qlist button').click();`);
  assert.ok(await waitFor(browser, `!document.querySelector('#lb-sheet').hidden &&
    document.querySelector('#lb-title').value === 'Original title' &&
    document.querySelector('#lb-desc').value === 'Original notes' &&
    document.querySelector('#lb-sheet .tag-editor [aria-pressed=true]')?.textContent === 'Reading list' &&
    document.querySelector('#lb-wan').value === 'https://example.org/public' &&
    document.querySelector('#lb-url').value === ${JSON.stringify(url)}`),
    'Continue editing must restore the original inputs');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`);
  assert.ok(await waitFor(browser, `document.querySelector('#lb-sheet').hidden &&
    JSON.parse(localStorage.getItem('lb-queue-dad')).length === 1`),
    'Cancelling must keep the original pending entry');
  await ev(`const originalFetch = window.fetch.bind(window);
    window.fetch = async (path, options) => {
      const response = await originalFetch(path, options);
      if (path === '/api/v1/batch') window.staleCardStatus = response.status;
      return response;
    };
    document.querySelector('li[data-item="it-tiles-1-1"] .pencil').click();
    document.querySelector('.inline-edit input[name=name]').value = 'Stale edit';
    document.querySelector('.inline-edit button[type=submit]').click();`);
  assert.ok(await waitFor(browser, "window.staleCardStatus === 409 && !!document.querySelector('.inline-edit [role=alert]:not(:empty)')"),
    'A card edit based on the stale DOM must still conflict after cancelling recovery. Status: ' +
      await run('window.staleCardStatus'));
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));");
  await ev("document.querySelector('#lb-qlist button').click();");
  assert.ok(await waitFor(browser, "!document.querySelector('#lb-sheet').hidden"));
  await ev(`document.querySelector('#lb-title').value = 'Edited title';
    document.querySelector('#lb-sheet button[type=submit]').click();`);
  assert.ok(await waitFor(browser, `localStorage.getItem('lb-queue-dad') === '[]'`),
    'A successful save must clear the pending entry');
  const response = await fetch(srv + '/api/v1/data?profile=dad', { headers: { Authorization: 'Bearer ' + writer } });
  assert.equal(response.status, 200);
  const items = (await response.json()).data.groups.flatMap((g) => g.items);
  const saved = items.filter((item) => item.url === url);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'Edited title');
  assert.equal(saved[0].desc, 'Original notes');
  assert.deepEqual(saved[0].tags, ['Reading list']);
  assert.ok(items.some((item) => item.name === 'Concurrent edit'));
  process.stdout.write('PASS offline queue conflict retains and saves the original inputs\n');

  const occupied = {
    id: 'it-tiles-1-1', name: 'Pending title', url: 'https://tiles-1.example.com/2',
  };
  await goHome(browser, srv, login);
  await ev(`localStorage.setItem('lb-queue-dad', JSON.stringify([
    {at:Date.now(), gid:'tiles-1', ops:[], value:${JSON.stringify(occupied)}},
    {at:Date.now(), gid:'tiles-1', ops:[], value:{id:'older-id', name:'Already saved', url:${JSON.stringify(url)}}},
  ]));`);
  await goHome(browser, srv, login);
  await ev(`document.querySelector('#lb-q').click();
    document.querySelector('#lb-queue > button').click();`);
  assert.ok(await waitFor(browser, `JSON.parse(localStorage.getItem('lb-queue-dad')).length === 1`),
    'Replay must clear entries already saved under a different ID while retaining an occupied ID');
  const [pending] = await run("JSON.parse(localStorage.getItem('lb-queue-dad'))");
  assert.deepEqual(pending.value, occupied);
  assert.equal(pending.issue, 'app.offline.occupied');
  assert.equal(pending.edit, true);
  process.stdout.write('PASS an occupied ID takes precedence over another bookmark matching the URL\n');

  const openPending = async () => {
    await ev(`document.querySelector('#lb-q').click();
      document.querySelector('#lb-qlist li button').click();`);
    assert.ok(await waitFor(browser, "!document.querySelector('#lb-sheet').hidden"));
  };
  const submitPendingWithDuplicate = async () => {
    await ev(`document.querySelector('#lb-sheet button[type=submit]').click();`);
    assert.ok(await waitFor(browser, "document.activeElement.matches('#lb-sheet .saved-bookmark button')"));
  };

  await goHome(browser, srv, login);
  await openPending();
  await ev("document.querySelector('#lb-title').value = 'Unsaved pending title';");
  await submitPendingWithDuplicate();
  assert.equal(await run("document.querySelector('#lb-title').value"), 'Unsaved pending title');
  assert.deepEqual(await run("JSON.parse(localStorage.getItem('lb-queue-dad'))"), [pending],
    'Submitting a duplicate URL from the recovery form must keep the occupied pending entry');
  process.stdout.write('PASS manual duplicate submission preserves the occupied pending entry\n');

  await goHome(browser, srv, login);
  const auth = { Authorization: 'Bearer ' + writer };
  const current = await fetch(srv + '/api/v1/data?profile=dad', { headers: auth }).then((r) => r.json());
  const concurrent = await fetch(srv + '/api/v1/batch', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      profile: 'dad', by: 'web', expectedRev: current.rev,
      ops: [{ op: 'set', path: 'groups/tiles-1/items/it-tiles-1-2/name', value: 'Fresh duplicate title' }],
    }),
  });
  assert.equal(concurrent.status, 200);
  assert.notEqual(await run(`document.querySelector('li[data-item="it-tiles-1-2"] b').textContent`), 'Fresh duplicate title',
    'The card must still show the old revision');
  await openPending();
  await submitPendingWithDuplicate();
  await ev("document.querySelector('#lb-sheet .saved-bookmark button').click();");
  assert.equal(await run("document.querySelector('.inline-edit input[name=name]').value"), 'Fresh duplicate title');
  await ev(`document.querySelector('.inline-edit input[name=name]').value = 'Saved from duplicate hint';
    document.querySelector('.inline-edit button[type=submit]').click();`);
  assert.ok(await waitFor(browser, `document.querySelector('li[data-item="it-tiles-1-2"] b')?.textContent === 'Saved from duplicate hint'`),
    'The duplicate editor must save using the revision of the bookmark it displayed');
  assert.deepEqual(await run("JSON.parse(localStorage.getItem('lb-queue-dad'))"), [pending]);
  process.stdout.write('PASS the duplicate editor uses its loaded revision without clearing the pending entry\n');
} finally {
  await browser.close();
}
