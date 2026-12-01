import assert from 'node:assert/strict';
import { connect, waitFor } from './harness.mjs';

const [, , port, , cdp] = process.argv;
const srv = 'http://127.0.0.1:' + port;
const dad = 'dad';
const kid = 'kid';
for (const profile of [dad, kid]) {
  const response = await fetch(srv + '/api/v1/profiles', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.LB_UI_ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: profile, title: profile, nopass: true }),
  });
  assert.equal(response.status, 201, await response.text());
}

const browser = await connect(cdp);
const { send, run, ev } = browser;
const openHome = async (profile) => {
  await send('Page.navigate', { url: srv + '/' });
  const ready = "document.querySelector('#lb-add:not([disabled])') !== null";
  assert.ok(await waitFor(browser, profile ? ready + ' && document.body.dataset.profile === ' + JSON.stringify(profile) : ready));
};
const selectProfile = async (profile) => {
  assert.equal(await run(`fetch('/pin', { method: 'POST', headers: {
    'Content-Type': 'application/x-www-form-urlencoded' }, body: ${JSON.stringify('profile=' + profile)}
  }).then((r) => r.status)`), 200);
};
const firstID = 'routine-first';
const frequentID = 'routine-frequent';
const first = 'Routine First';
const frequent = 'Routine Frequent';
const ops = [{ op: 'add', path: 'groups', value: { id: 'daily', title: 'Daily', layout: 'tiles' } },
  ...[[firstID, first], [frequentID, frequent]].map(([id, name]) => ({
    op: 'add', path: 'groups/daily/items', value: { id, name, url: srv + '/healthz?bookmark=' + id },
  })),
];
async function seedProfile(profile) {
  await selectProfile(profile);
  const body = JSON.stringify({ profile, by: 'web', expectedRev: 0, ops });
  assert.equal(await run(`fetch('/api/v1/batch', { method:'POST',
    headers:{'Content-Type':'application/json'}, body:${JSON.stringify(body)} }).then(r => r.status)`), 200);
}
const sendKey = (key, ctrlKey = false) => ev(`document.activeElement.dispatchEvent(
  new KeyboardEvent('keydown', { key:${JSON.stringify(key)}, ctrlKey:${ctrlKey}, bubbles:true }));`);
const openCmdk = async () => {
  await sendKey('k', true);
  assert.ok(await waitFor(browser, "!document.querySelector('.cmdk').hidden && document.activeElement.id === 'lb-k'"));
};
const selected = () => run("document.querySelector('#lb-k-list [aria-selected=true] b')?.textContent");
const clickFrequent = async () => {
  await ev(`document.querySelector('li[data-item="${frequentID}"] a.card').click();`);
  assert.ok(await waitFor(browser, `location.pathname === '/healthz' && location.search === '?bookmark=${frequentID}'`));
  await openHome();
};

try {
  await send('Page.navigate', { url: srv + '/' });
  assert.ok(await waitFor(browser, "location.pathname === '/' && document.readyState === 'complete'"));
  await seedProfile(dad);
  await seedProfile(kid);
  await selectProfile(dad);
  await openHome(dad);

  await clickFrequent();
  await openCmdk();
  assert.notEqual(await selected(), frequent, 'One opening must keep the original ordering');
  await sendKey('Escape');

  await clickFrequent();
  await openCmdk();
  assert.equal(await selected(), frequent, 'Two openings must select the frequent bookmark by default');
  await sendKey('Enter');
  assert.ok(await waitFor(browser, `location.pathname === '/healthz' && location.search === '?bookmark=${frequentID}'`),
    'Enter must navigate to the selected bookmark');
  process.stdout.write('PASS frequent bookmark appears first and Enter opens it\n');

  await openHome();
  await openCmdk();
  await ev(`const input = document.querySelector('#lb-k'); input.value = 'Routine';
    input.dispatchEvent(new Event('input', { bubbles:true }));`);
  assert.deepEqual(await run("[...document.querySelectorAll('#lb-k-list [role=option] b')].map(row => row.textContent)"),
    [first, frequent], 'Typing keeps matching bookmarks in page order');
  process.stdout.write('PASS query results keep their existing order\n');

  await sendKey('Escape');
  await selectProfile(kid);
  await openHome(kid);
  assert.equal(await run('document.body.dataset.profile'), kid);
  await openCmdk();
  assert.notEqual(await selected(), frequent, 'The same item ID in another profile must start without a history');
  await sendKey('Escape');
  await clickFrequent();
  await openCmdk();
  assert.notEqual(await selected(), frequent, 'One opening in the second profile must not inherit the first profile count');
  process.stdout.write('PASS bookmark usage stays isolated across profiles\n');
} finally {
  await browser.close();
}
