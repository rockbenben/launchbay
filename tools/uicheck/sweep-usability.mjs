import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { connect, seedFixture, waitFor } from './harness.mjs';

const srv = `http://127.0.0.1:${process.argv[2]}`;
const admin = process.env.LB_UI_ADMIN, token = process.env.LB_UI_WRITE;
await seedFixture(srv, admin, token);
const tagged = await fetch(srv + '/api/v1/batch', { method: 'POST',
  headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ profile: 'dad', by: 'web', ops: [
    { op: 'set', path: 'groups/tiles-1/items/it-tiles-1-1/tags', value: ['常用', '工具'] },
    { op: 'set', path: 'groups/feat-1/items/it-feat-1-ext/alias', value: ['browser-configuration'] },
  ] }) });
assert.equal(tagged.status, 200, await tagged.text());
const c = await connect(process.argv[4]);
const { send, run, ev, sleep } = c;
const post = async (url, body) => {
  const r = await fetch(srv + url, { method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(r.status, 201, await r.text());
};
const home = async (profile = 'dad') => {
  await send('Page.navigate', { url: srv + '/healthz' });
  await sleep(150);
  await run(`fetch('/pin',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'profile=${profile}'}) .then(r=>r.status)`);
  await send('Page.navigate', { url: srv + '/' });
  await waitFor(c, `!!document.querySelector('#lb-add:enabled')`, 8000);
};
const screenshot = async name => {
  if (!process.env.LB_UI_SHOTS) return;
  fs.mkdirSync(process.env.LB_UI_SHOTS, { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(process.env.LB_UI_SHOTS, name + '.png'), Buffer.from(shot.result.data, 'base64'));
};
try {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
  await home();
  // Compare the same server-rendered header before and after its module runs.
  const bounds = `[...document.querySelectorAll('header form.search, header form.search input')].map(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x, y, width, height];
  })`;
  const headerActions = `[...document.querySelectorAll('#lb-add, #lb-multi, #lb-theme-quick')]`;
  const groupBounds = `[...document.querySelectorAll('main section[data-gid]')].map(group => {
    const heading = group.querySelector('h2').getBoundingClientRect();
    const items = group.querySelector('ul').getBoundingClientRect();
    const empty = group.querySelector('.grp-empty').getBoundingClientRect();
    return [heading.width, heading.height, items.top - heading.top, empty.width, empty.height];
  })`;
  const groupActions = `[...document.querySelectorAll('.grp-add, .layoutbtn, .grp-empty-add')]`;
  for (const width of [2560, 390, 1280]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: width === 390 });
    await send('Emulation.setScriptExecutionDisabled', { value: true });
    let before, groupsBefore, actionCount;
    try {
      await send('Page.navigate', { url: srv + '/?header-check=before' });
      assert.equal(await waitFor(c, `location.search === '?header-check=before' && document.readyState === 'complete'`), true);
      assert.deepEqual(await run(`${headerActions}.map(el => [el.disabled, getComputedStyle(el).visibility])`),
        Array(3).fill([true, 'hidden']));
      before = await run(bounds);
      assert.equal(before.length, 2);
      groupsBefore = await run(groupBounds);
      actionCount = groupsBefore.length * 3;
      assert.ok(actionCount > 0);
      assert.equal(await run(`${groupActions}.filter(el => el.disabled && getComputedStyle(el).visibility === 'hidden').length`), actionCount);
    } finally {
      await send('Emulation.setScriptExecutionDisabled', { value: false });
    }
    await send('Page.navigate', { url: srv + '/?header-check=after' });
    assert.equal(await waitFor(c, `location.search === '?header-check=after' && !!document.querySelector('#lb-add:enabled')`), true);
    assert.deepEqual(await run(`${headerActions}.map(el => [el.disabled, getComputedStyle(el).visibility])`),
      Array(3).fill([false, 'visible']));
    assert.deepEqual(await run(bounds), before, `Search bounds changed at ${width}px`);
    assert.deepEqual(await run(groupBounds), groupsBefore, `Group heading or empty-state bounds changed at ${width}px`);
    assert.equal(await run(`document.querySelector('.bookmark-header h1').offsetHeight > 1`), false);
    assert.deepEqual(await run(`[...document.querySelectorAll('[data-item="it-tiles-1-1"] .tag')]
      .filter(t => t.offsetHeight).map(t => t.textContent)`), ['常用']);
    assert.equal(await run(`!!document.querySelector('.desk-posters,.shortcut-settings')`), false);
    const shortcuts = await run(`[...document.querySelectorAll('.feat-row [data-item]')].map(li => li.dataset.item)`);
    assert.equal(shortcuts.length, 4);
    assert.equal(new Set(shortcuts).size, shortcuts.length);
    assert.equal(await run(`!!document.querySelector('.desk-tabs')`), true);
    const headerPalette = await run(`(() => {
      const style = selector => getComputedStyle(document.querySelector(selector));
      const header = style('.bookmark-header');
      const surfaces = ['#lb-sheet', '#lb-prefs', '.cmdk', '.multibar', '.shell'].map(style);
      return {
        shared: ['--ink', '--ink2', '--surface', '--ring'].every(key =>
          header.getPropertyValue(key) && surfaces.every(s => header.getPropertyValue(key) === s.getPropertyValue(key))),
        badges: style('.link-mode').backgroundColor === style('.profmenu .badge').backgroundColor,
        search: style('.search-key').display === 'none' ||
          style('.search-key').backgroundColor === style('.profmenu .badge').backgroundColor,
      };
    })()`);
    assert.deepEqual(headerPalette, { shared: true, badges: true, search: true }, `Header palette at ${width}px`);
    assert.equal(await run(`document.querySelectorAll('#lb-add').length`), 1);
    assert.equal(await run(`document.querySelectorAll('#lb-prefs-open').length`), 1);
    if (width === 390) {
      assert.equal(await run(`document.querySelector('.desk-tabs').children[2].id`), 'lb-add');
      assert.equal(await run(`document.querySelector('.desk-tabs').lastElementChild.id`), 'lb-prefs-open');
      assert.equal(await run(`(() => {
        const r = document.getElementById('lb-add').getBoundingClientRect();
        return Math.abs(r.x + r.width / 2 - innerWidth / 2) < 1 && r.bottom <= innerHeight && r.top >= innerHeight - 90;
      })()`), true);
      await ev(`document.querySelector('.desk-tabs details:last-of-type summary').click()`);
      assert.equal(await waitFor(c, `!!document.querySelector('.desk-tabs [open] button')`), true);
      await ev(`[...document.querySelectorAll('.desk-tabs [open] button')].find(b => b.textContent === '# 常用').click()`);
      assert.equal(await run(`document.querySelector('header input[name=q]').value`), '常用');
      await ev(`document.querySelector('header .search-clear').click(); window.scrollTo({top:0,behavior:'instant'})`);
    } else {
      assert.equal(await run(`document.getElementById('lb-add').parentElement.className`), 'bookmark-header');
      assert.equal(await run(`getComputedStyle(document.querySelector('a.feat-card'), '::after').content`), 'none');
      for (const idx of [0, 1]) {
        await ev(`document.querySelectorAll('.desk-tabs details summary')[${idx}].click()`);
        assert.equal(await run(`getComputedStyle(document.querySelectorAll('.desk-tabs details summary')[${idx}], '::before').content`), '""');
        await ev(`document.querySelectorAll('.desk-tabs details summary')[${idx}].click()`);
      }
      await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
      assert.equal(await waitFor(c, `document.querySelectorAll('#lb-k-list li').length > 0`), true);
      assert.equal(await run(`document.getElementById('lb-k-list').textContent.includes('[object ')`), false);
      await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    }
    assert.equal(await waitFor(c, `document.querySelector('.gnav a[aria-current="location"]')?.hash === '#f-feat-1'`),
      true, `Navigation should highlight the first visible feature group at ${width}px`);
    assert.equal(await run(`${groupActions}.filter(el => !el.disabled && getComputedStyle(el).visibility === 'visible').length`), actionCount);
    console.log(`PASS search and group layouts stayed stable at ${width}px`);

    try {
      await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      assert.equal(await waitFor(c, `!!document.getElementById('lb-off')`), true);
      assert.equal(await run(`(() => {
        const header = document.querySelector('.bookmark-header');
        const notice = document.getElementById('lb-off');
        return !header.contains(notice) &&
          notice.getBoundingClientRect().top >= header.getBoundingClientRect().bottom &&
          document.documentElement.scrollWidth <= document.documentElement.clientWidth;
      })()`), true);
      assert.deepEqual(await run(bounds), before, `Offline notice moved the search box at ${width}px`);
      console.log(`PASS offline notice stayed below the header without moving search at ${width}px`);
    } finally {
      await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    }
    assert.equal(await waitFor(c, `!document.getElementById('lb-off')`), true);
  }
  assert.equal(await run(`!!document.querySelector('li[data-item] .pick-chk')`), true);
  assert.equal(await run(`!!document.getElementById('lb-theme-quick')`), true);
  const search = async (query) => ev(`
    const input = document.querySelector('header input[type=search]');
    input.focus();
    input.value = ${JSON.stringify(query)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return [...document.querySelectorAll('main li[data-item]:not([hidden])')].map(li => li.dataset.item);
  `);
  assert.deepEqual(await search('browser-configuration'), ['it-feat-1-ext']);
  assert.deepEqual(await search('chrome://settings'), ['it-feat-1-ext']);
  assert.equal(await run(`document.getElementById('lb-suggestions').hidden`), true);
  assert.equal((await search('大卡组')).length, 4);
  assert.equal(await run(`document.querySelectorAll('#lb-suggestions [role=option]').length`), 3);
  await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown', bubbles:true}))`);
  assert.equal(await run(`document.getElementById(document.activeElement.getAttribute('aria-activedescendant')).querySelector('b').textContent`), '辛');
  assert.equal(await ev(`
    const input = document.activeElement;
    const accepted = input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape',
      isComposing: true, bubbles: true, cancelable: true }));
    return accepted && input.value === '大卡组';
  `), true);
  assert.deepEqual(await search('nothing-matches-this-query'), []);
  assert.equal(await ev(`const status = document.querySelector('.live-nomatch [role=status]');
    return status.textContent.includes('nothing-matches-this-query') && getComputedStyle(status).display !== 'none';`), true);
  assert.equal(await run(`[...document.querySelectorAll('header .search-clear:not([hidden])')].length`), 1);
  const cancelSpot = await ev(`
    const rect = document.activeElement.getBoundingClientRect();
    return { x: rect.right - 18, y: rect.top + rect.height / 2 };
  `);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...cancelSpot });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...cancelSpot });
  assert.equal(await run(`document.querySelector('header input[type=search]').value`), 'nothing-matches-this-query');
  assert.equal(await ev(`
    document.body.dataset.profileView = 'wall';
    const state = document.querySelector('.live-nomatch');
    const result = state.getClientRects().length === 1 && getComputedStyle(state).columnSpan === 'all';
    delete document.body.dataset.profileView;
    return result;
  `), true);
  await ev(`document.querySelector('header .search-clear').click()`);
  assert.equal(await run(`document.querySelector('.live-nomatch').hidden`), true);
  assert.equal(await run(`document.activeElement.matches('header input[type=search]') && !document.body.hasAttribute('data-searching')`), true);
  assert.equal(await run(`[...document.querySelectorAll('main li[data-item]')]
    .every(li => li.querySelector('button.pencil')?.parentElement === li)`), true);
  const groupAdd = 'section[data-gid="list-1"] .grp-add';
  await ev(`const button = document.querySelector('${groupAdd}'); button.focus(); button.click();`);
  assert.equal(await run(`document.getElementById('lb-group').value`), 'list-1');
  await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));`);
  assert.equal(await run(`document.getElementById('lb-sheet').hidden && document.activeElement.matches('${groupAdd}')`), true);
  await ev(`document.querySelector('.desk-tools button[aria-expanded]').click()`);
  assert.equal(await run(`document.querySelector('.gnav a[href="#f-feat-1"]').getClientRects().length`), 1);
  await ev(`document.querySelector('.gnav a[href="#f-feat-1"]').click()`);
  await waitFor(c, `document.querySelector('.gnav a[href="#f-feat-1"]').getAttribute('aria-current') === 'location'`, 8000);
  assert.equal(await run(`document.activeElement.id`), 'f-feat-1');
  await home();
  await ev(`document.querySelector('.desk-more summary').click()`);
  assert.equal(await run(`document.getElementById('lb-theme-quick').offsetHeight >= 44 && !document.querySelector('.desk-tabs > a')`), true);
  await ev(`document.getElementById('lb-theme-quick').click()`);
  await waitFor(c, `!!document.documentElement.dataset.theme`, 8000);
  const quickTheme = await run(`document.documentElement.dataset.theme`);
  await home();
  assert.equal(await run(`document.documentElement.dataset.theme`), quickTheme);
  assert.equal(await run(`document.querySelector('meta[name="theme-color"]').content ===
    getComputedStyle(document.documentElement).backgroundColor`), true);
  await ev(`
    const fetchOriginal = window.fetch;
    document.querySelector('.desk-more summary').click();
    const button = document.getElementById('lb-theme-quick');
    window.fetch = () => Promise.resolve(new Response(null, { status: 503 }));
    button.focus();
    try { button.click(); } finally { window.fetch = fetchOriginal; }
  `);
  await waitFor(c, `document.getElementById('lb-banner')?.textContent.includes('503')`, 8000);
  assert.equal(await run(`document.documentElement.dataset.theme`), quickTheme);
  assert.equal(await run(`document.activeElement.id`), 'lb-theme-quick');
  await home();
  console.log('PASS live search fields, IME, group add focus, navigation and persisted quick theme');
  await screenshot('desktop-hint');
  const pressEscape = async () => {
    const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  };
  for (const view of ['wall', 'dense', 'groups']) {
    await run(`fetch('/prefs', {method:'POST', body:new URLSearchParams({view:'${view}'})})`);
    await home();
    assert.equal(await waitFor(c, `document.body.dataset.profileView === '${view}' &&
      document.querySelectorAll('.feat-row [data-art]').length === 4 && !!document.querySelector('.desk-tools')`), true);
    assert.equal(await run(`document.querySelector('.feat').offsetWidth === document.querySelector('main').clientWidth`), true);
    await ev(`document.querySelector('.feat-row .pencil').click()`);
    assert.equal(await run(`!!document.querySelector('#lb-card-style') &&
      document.querySelector('.inline-edit input[name=name]').value === document.querySelector('.feat-card b').textContent`), true);
    await pressEscape();
    assert.equal(await run(`!document.querySelector('.inline-edit')`), true);
  }
  await ev(`document.querySelector('.feat-row .pencil').click();
    document.querySelector('.art-choice[data-art=dots]').click();
    const color = document.querySelector('#lb-card-color');
    color.value = '#163c52';
    color.dispatchEvent(new Event('input'));`);
  assert.equal(await run(`document.querySelectorAll('#lb-card-style .art-choice').length === 12 &&
    document.querySelector('.art-choice[aria-pressed=true]').dataset.art === 'dots' &&
    document.querySelector('.inline-edit .artwork').dataset.cardTone === 'dark'`), true);
  await ev(`document.querySelector('.inline-edit button[type=submit]').click()`);
  await waitFor(c, `!!document.querySelector('.feat-row [data-card-style="dots#163c52"]')`);
  await home();
  assert.equal(await run(`getComputedStyle(document.querySelector('.feat-row [data-art=dots] .feat-card')).backgroundColor`), 'rgb(22, 60, 82)');
  await ev(`document.querySelector('.feat-row .pencil').click()`);
  await screenshot('card-picker');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await waitFor(c, `getComputedStyle(document.querySelector('#lb-card-style')).gridTemplateColumns.split(' ').length === 4 &&
    document.querySelector('.inline-edit').scrollWidth <= document.querySelector('.inline-edit').clientWidth`), true);
  await screenshot('card-picker-mobile');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
  await run(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 600;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, 1200, 600);
    gradient.addColorStop(0, '#6632ad');
    gradient.addColorStop(1, '#79ffff');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 1200, 600);
    const file = new File([await new Promise(resolve => canvas.toBlob(resolve))], 'cover.png', {type:'image/png'});
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector('.card-patterns input[type=file]');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  })()`);
  assert.equal(await waitFor(c, `document.querySelector('.inline-edit .card-photo')?.naturalWidth === 800`), true);
  await screenshot('card-image');
  await ev(`document.querySelector('.inline-edit button[type=submit]').click()`);
  assert.equal(await waitFor(c, `!!document.querySelector('.feat-row .card-photo')`), true);
  await home();
  assert.equal(await waitFor(c, `document.querySelector('.feat-row .card-photo')?.naturalWidth === 800`), true);
  await ev(`document.querySelector('.feat-row .pencil').click();
    document.querySelector('.card-actions button:last-child').click();`);
  assert.equal(await run(`!document.querySelector('.inline-edit .card-photo')`), true);
  await ev(`document.querySelector('.inline-edit button[type=submit]').click()`);
  assert.equal(await waitFor(c, `!document.querySelector('.feat-row .card-photo,.inline-edit')`), true);
  for (const layout of ['list', 'feature']) {
    const result = await fetch(srv + '/api/v1/batch', { method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: 'dad', by: 'web', ops: [{ op: 'set', path: 'groups/feat-1/layout', value: layout }] }) });
    assert.equal(result.status, 200, await result.text());
    await home();
    assert.equal(await run(`document.querySelectorAll('.desk-poster,.feat-card').length`), layout === 'list' ? 0 : 4);
  }
  console.log('PASS D2 cards only in featured groups, custom artwork and color survive reload');
  // Both settings surfaces share a pane: spacing must separate the actual forms,
  // not just the outer container that holds the hidden panes.
  const checkSettingsSpacing = async (surface = 'settings') => {
    const gaps = await run(`(() => {
      const rows = [...document.querySelectorAll('#prefs-pane-look > .prefs-row')]
        .map(row => row.getBoundingClientRect()).filter(rect => rect.height > 0 && rect.width > 0);
      return rows.slice(1).map((rect, i) => rect.top - rows[i].bottom);
    })()`);
    assert.ok(gaps.length >= 1, `${surface}: expected visible settings forms`);
    assert.ok(gaps.every(gap => gap >= 10), `${surface}: settings forms touch: gaps=${gaps.join(', ')}`);
  };
  await ev(`document.getElementById('lb-prefs-open').click()`);
  await waitFor(c, `!!document.querySelector('#lb-prefs #prefs-pane-look > .prefs-row')`, 8000);
  await checkSettingsSpacing();
  for (const position of ['header', 'center']) {
    const option = `document.querySelector('#lb-prefs button[name=searchPosition][value=${position}]')`;
    await ev(`${option}.click()`);
    assert.equal(await waitFor(c, `document.body.dataset.searchPosition === '${position}' && ${option}.getAttribute('aria-pressed') === 'true'`), true);
    assert.equal(await run(`document.querySelector('.bookmark-header .search').getBoundingClientRect().top <
      document.querySelector('.desk-brand').getBoundingClientRect().bottom`), position === 'header');
  }
  for (const density of ['comfortable', 'compact']) {
    const option = `document.querySelector('button[name=desktopDensity][value=${density}]')`;
    await ev(`${option}.click()`);
    assert.equal(await waitFor(c, `${option}.getAttribute('aria-pressed') === 'true'`), true);
    assert.equal(await run(`document.querySelector('.feat-card').offsetHeight === 120`), density === 'compact');
  }
  const bgOption = v => `document.querySelector('#lb-prefs button[name=cardBackground][value=${v}]')`;
  await ev(`${bgOption('hide')}.click()`);
  assert.equal(await waitFor(c, `document.body.dataset.cardBackground === 'hide' && ${bgOption('hide')}.getAttribute('aria-pressed') === 'true'`), true);
  assert.equal(await run(`getComputedStyle(document.querySelector('#main-content .feat-card'), '::before').display`), 'none');
  await send('Page.navigate', { url: srv + '/' });
  await waitFor(c, `!!document.querySelector('#lb-add:enabled')`, 8000);
  assert.equal(await run(`document.body.dataset.cardBackground`), 'hide');
  assert.equal(await run(`getComputedStyle(document.querySelector('#main-content .feat-card'), '::before').display`), 'none');
  await ev(`document.getElementById('lb-prefs-open').click()`);
  await waitFor(c, `!!${bgOption('show')}`, 8000);
  await ev(`${bgOption('show')}.click()`);
  assert.equal(await waitFor(c, `document.body.dataset.cardBackground === 'show' && ${bgOption('show')}.getAttribute('aria-pressed') === 'true'`), true);
  assert.notEqual(await run(`getComputedStyle(document.querySelector('#main-content .feat-card'), '::before').display`), 'none');
  const tabs = 'form[action="/prefs/tabs"]';
  const itemLink = 'main a.card[href]';
  const currentTabs = await run(`document.querySelector('${tabs} [aria-pressed=true]').value`);
  const nextTabs = currentTabs === '1' ? '0' : '1';
  const selectTabs = value => `document.querySelector('${tabs} button[value="${value}"]')`;
  await ev(`
    const fetchOriginal = window.fetch;
    window.fetch = () => Promise.resolve(new Response('{}', { status: 409 }));
    try { ${selectTabs(nextTabs)}.click(); } finally { window.fetch = fetchOriginal; }
  `);
  assert.equal(await waitFor(c, "!!document.querySelector('#lb-prefs .notice[role=alert]')"), true);
  assert.equal(await run(`${selectTabs(currentTabs)}.getAttribute('aria-pressed')`), 'true');
  await ev(`${selectTabs(nextTabs)}.click()`);
  assert.equal(await waitFor(c, `${selectTabs(nextTabs)}.getAttribute('aria-pressed') === 'true'`), true);
  assert.equal(await run(`document.querySelector('${itemLink}').target`), nextTabs === '1' ? '_blank' : '');
  assert.equal(await run(`document.querySelector('a.feat-card').target`), nextTabs === '1' ? '_blank' : '');
  await ev(`${selectTabs(currentTabs)}.click()`);
  assert.equal(await waitFor(c, `${selectTabs(currentTabs)}.getAttribute('aria-pressed') === 'true'`), true);
  console.log('PASS bookmark tab settings update links only after saving');

  await ev(`document.querySelector('.prefs-row > details:has(.prefs-bg) > summary').click()`);
  assert.equal(await run(`document.querySelector('.prefs-bg input[type=file]').getBoundingClientRect().width > 0`), true);
  await ev(`document.querySelector('form[action="/prefs/background"] button[type=submit]').click()`);
  assert.equal(await waitFor(c, "document.querySelector('#lb-prefs .notice')?.textContent.includes('4 MB')"), true);

  await ev(`
    window.emptyBackgroundNotice = document.querySelector('#lb-prefs .notice');
    const upload = document.querySelector('form[action="/prefs/background"] input[type=file]');
    const files = new DataTransfer();
    files.items.add(new File(['not an image'], 'invalid.png', { type: 'image/png' }));
    upload.files = files.files;
    upload.dispatchEvent(new Event('change', { bubbles: true }));
    const fetchOriginal = window.fetch;
    window.invalidBackgroundRequests = 0;
    window.fetch = (...args) => {
      if (args[0] === '/prefs/background') window.invalidBackgroundRequests++;
      return fetchOriginal(...args);
    };
    try { upload.form.querySelector('button[type=submit]').click(); }
    finally { window.fetch = fetchOriginal; }
  `);
  assert.equal(await waitFor(c, `document.querySelector('#lb-prefs .notice') !== window.emptyBackgroundNotice
    && document.querySelector('#lb-prefs .notice')?.textContent.includes('4 MB')`), true);
  assert.equal(await run('window.invalidBackgroundRequests'), 1);
  assert.equal(await run("!document.getElementById('lb-prefs').hidden"), true);
  console.log('PASS invalid background gets one request and a localized message');
  await ev(`
    const upload = document.querySelector('form[action="/prefs/background"] input[type=file]');
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a99sAAAAASUVORK5CYII='), c => c.charCodeAt(0));
    const files = new DataTransfer();
    files.items.add(new File([bytes], 'background.png', { type: 'image/png' }));
    upload.files = files.files;
    upload.dispatchEvent(new Event('change', { bubbles: true }));
    upload.form.querySelector('button[type=submit]').click();
  `);
  assert.equal(await waitFor(c, `document.documentElement.dataset.bg === '1'
    && document.getElementById('lb-prefs')?.hidden === false`, 8000), true);
  assert.equal(await waitFor(c, `(() => {
    const root = getComputedStyle(document.documentElement);
    const preview = document.querySelector('.prefs-bg-preview');
    return root.backgroundSize.startsWith('cover') && root.backgroundRepeat.startsWith('no-repeat')
      && preview && root.backgroundImage.includes(preview.src);
  })()`), true);
  console.log('PASS background upload updates the page and reopens settings');
  await screenshot('settings-desktop');
  const languages = await run(`Array.from(document.querySelector('#lb-prefs-language').options, o => o.value).filter(Boolean)`);
  assert.equal(languages.length, 18);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  for (const lang of languages) {
    const catalog = JSON.parse(fs.readFileSync(new URL(`../../internal/i18n/messages/${lang}.json`, import.meta.url), 'utf8'));
    const htmlLang = ({ zh: 'zh-CN', zh_TW: 'zh-TW', pt_BR: 'pt-BR' })[lang] ?? lang;
    if (await run('document.documentElement.lang') !== htmlLang) {
      await ev(`const select = document.querySelector('#lb-prefs-language');
        select.value = ${JSON.stringify(lang)};
        select.form.querySelector('button[type=submit]').click();`);
      await waitFor(c, `document.documentElement.lang === ${JSON.stringify(htmlLang)}`, 8000);
      await waitFor(c, `!!document.querySelector('#lb-sheet-h')`, 8000);
      await ev(`document.getElementById('lb-prefs-open').click()`);
      await waitFor(c, `!!document.querySelector('#lb-prefs-language')`, 8000);
    }
    await checkSettingsSpacing(`mobile ${lang}`);
    assert.equal(await run(`document.getElementById('lb-prefs-open').textContent`), catalog['prefs.open.label'], lang);
    assert.equal(await run(`document.getElementById('lb-prefs-h').textContent`), catalog['prefs.heading'], lang);
    const headings = await run(`Array.from(document.querySelectorAll('#prefs-pane-look > h3'), h => h.textContent)`);
    assert.deepEqual(headings, ['general', 'appearance', 'opening'].map(section => catalog[`prefs.section.${section}`]), lang);
    assert.equal(await run(`(() => {
      const options = [...document.querySelectorAll('.prefs-view-options button')];
      return options.length === 3 && options.every(button => {
        const preview = getComputedStyle(button, '::before');
        return preview.content !== 'none' && preview.backgroundImage !== 'none' && button.getBoundingClientRect().height >= 44;
      });
    })()`), true, `${lang} has three usable layout previews`);
    assert.equal(await run(`document.getElementById('lb-sheet-h').textContent`), catalog['app.sheetTitle'], lang);
    assert.equal(await run(`document.querySelector('#lb-prefs .close').getAttribute('aria-label')`), catalog['app.close'], lang);
    assert.equal(await run(`document.querySelector('.cmdk[role=dialog]').getAttribute('aria-label')`), catalog['app.cmdk.aria'], lang);
    assert.equal(await run(`document.documentElement.dir`), lang === 'ar' ? 'rtl' : '', lang);
    assert.equal(await run(`(() => {
      const panes = document.querySelector('#lb-prefs .prefs-panes');
      return panes.scrollWidth === panes.clientWidth;
    })()`), true, `${lang} settings overflow on a 390px viewport`);
    if (['ar', 'pt_BR', 'vi'].includes(lang)) await screenshot(`settings-mobile-${lang}`);
  }
  await ev(`document.querySelector('#lb-prefs button[name=theme][value=light]').click()`);
  await waitFor(c, `document.documentElement.dataset.theme === 'light'`, 8000);
  await run(`fetch('/admin/login', {
    method: 'POST', body: new URLSearchParams({key: ${JSON.stringify(admin)}})
  }).then(r => r.status)`);
  await send('Page.navigate', { url: srv + '/admin' });
  await waitFor(c, `!!document.getElementById('lb-admin-language')`, 8000);
  assert.equal(await run(`document.documentElement.lang`), 'vi');
  assert.equal(await run(`document.documentElement.dataset.theme`), 'light');
  assert.equal(await run(`document.getElementById('lb-admin-language').options.length`), 19);
  assert.equal(await run(`(() => {
    const nav = document.querySelector('.adm-bar nav');
    const logout = nav.querySelector('button');
    return nav.scrollWidth === nav.clientWidth && logout.scrollWidth === logout.clientWidth;
  })()`), true, 'long administration actions fit on a narrow screen');
  await screenshot('admin-mobile-vi');
  await run(`fetch('/admin/logout', {method: 'POST'}).then(r => r.status)`);
  await home();
  await waitFor(c, `!!document.getElementById('lb-sheet-h')`, 8000);
  await ev(`document.getElementById('lb-prefs-open').click()`);
  await waitFor(c, `!!document.querySelector('#lb-prefs button[name=theme][value=auto]')`, 8000);
  await ev(`document.querySelector('#lb-prefs button[name=theme][value=auto]').click()`);
  await waitFor(c, `!document.documentElement.hasAttribute('data-theme')`, 8000);
  console.log('PASS management inherits the active language and theme; system theme removes the explicit override');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: srv + '/prefs' });
  await waitFor(c, `!!document.querySelector('#prefs-pane-look > .prefs-row')`, 8000);
  await checkSettingsSpacing();
  assert.equal(await run(`document.querySelector('#lb-prefs-language').value`), languages.at(-1));
  await ev(`const select = document.querySelector('#lb-prefs-language');
    select.value = '';
    select.form.querySelector('button[type=submit]').click();`);
  await waitFor(c, `location.pathname === '/' && document.documentElement.lang === 'zh-CN'`, 8000);
  console.log('PASS all 18 languages render the main page, settings, add dialog and command palette; standalone settings restores the default');
  await ev(`document.querySelector('.skip-link').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  assert.equal(await run(`document.activeElement===document.querySelector('main')`), true);
  console.log('PASS settings forms remain separate in both surfaces; keyboard skip reaches main');
  await run(`fetch('/prefs',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'theme=light'}).then(r=>r.status)`);
  await home();
  await screenshot('desktop-light');
  const checkboxVisible = `getComputedStyle(document.querySelector('li[data-item] .pick-chk')).display !== 'none'`;
  const card = await run(`(() => {
    const rect = document.querySelector('li[data-item]').getBoundingClientRect();
    return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...card });
  assert.equal(await run(checkboxVisible), false);
  await ev(`document.querySelector('.desk-more summary').click(); document.getElementById('lb-multi').click()`);
  assert.equal(await run(`document.body.dataset.multi === 'on' && !document.querySelector('.multibar').hidden
    && document.getElementById('lb-multi').getAttribute('aria-pressed') === 'true'`), true);
  assert.equal(await run(checkboxVisible), true);
  await ev(`document.querySelector('li[data-item] .pick-chk').click()`);
  assert.equal(await run(`document.querySelector('.pick-chk').getAttribute('aria-pressed')`), 'true');
  for (const [index, exit] of [[0, 'Escape'], [1, 'cancel'], [2, 'cancel']]) {
    const opener = `.multibar button:nth-child(${index + 1})`;
    const bulkDialog = '.sheet[role="dialog"]:not([hidden])';
    await ev(`const button = document.querySelector(${JSON.stringify(opener)}); button.focus(); button.click()`);
    assert.equal(await run(`!!document.querySelector('${bulkDialog}') && !!document.querySelector('main').closest('[inert]')`), true);
    assert.equal(await run("document.getElementById('lb-banner').getClientRects().length"), 0);
    if (index === 1) {
      await ev("document.querySelector('.bulk-tags .primary').click()");
      assert.equal(await run("!!document.querySelector('.bulk-tags [role=alert]').textContent"), true);
    }
    if (exit === 'Escape') await pressEscape();
    else await ev(`document.querySelector('${bulkDialog} .sheet-actions:last-child button:last-child').click()`);
    assert.equal(await run(`!document.querySelector('${bulkDialog}') && !document.querySelector('main').closest('[inert]')
      && document.activeElement === document.querySelector('${opener}')
      && document.body.dataset.multi === 'on'
      && document.querySelector('.pick-chk').getAttribute('aria-pressed') === 'true'`), true);
  }
  assert.equal(await run(`!!document.getElementById('lb-banner')`), true);
  await pressEscape();
  assert.equal(await run(`!document.body.dataset.multi && !document.getElementById('lb-banner')
    && document.getElementById('lb-multi').getAttribute('aria-pressed') === 'false'
    && document.activeElement === document.querySelector('.desk-more summary') && !document.querySelector('.desk-more').open`), true);
  assert.equal(await run(checkboxVisible), false);
  console.log('PASS multi-select hides inactive checkboxes, restores focus after dialogs and clears its hint on exit');

  // Force a conflicting suggestion while preserving the real batch write.
  await ev(`window.__fetch=window.fetch;window.fetch=(url,opts)=>String(url).includes('/api/v1/resolve')?Promise.resolve(new Response(JSON.stringify({title:'Drop target',suggestedGroup:{id:'tiles-1',title:'Tiles'}}),{headers:{'Content-Type':'application/json'}})):window.__fetch(url,opts)`);
  await ev(`const dt=new DataTransfer();dt.setData('text/uri-list','https://drop.example.com/explicit');const e=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt});document.querySelector('h2[data-group="list-1"]').dispatchEvent(e)`);
  await waitFor(c, `!!document.querySelector('[data-gid="list-1"] a[href="https://drop.example.com/explicit"]')`, 8000);
  const data = await (await fetch(srv + '/api/v1/data?profile=dad', { headers: { Authorization: 'Bearer ' + token } })).json();
  assert.ok(data.data.groups.find(g => g.id === 'list-1').items.some(i => i.url === 'https://drop.example.com/explicit'));
  console.log('PASS explicit drop target wins over suggested group on screen and disk');

  await post('/api/v1/profiles', { id: 'empty-ui', title: 'New profile', nopass: true });
  await home('empty-ui');
  assert.equal(await run(`!!document.querySelector('[data-add-first]:not([hidden])') && !!document.querySelector('.empty-actions a[href="/import"]')`), true);
  await screenshot('empty-start');
  assert.equal(await run(`fetch('/import').then(r => r.text()).then(html =>
    !!new DOMParser().parseFromString(html, 'text/html').querySelector('input[type=file][name=bookmarks]'))`), true);
  await ev(`document.querySelector('[data-add-first]').click()`);
  assert.equal(await run(`!document.getElementById('lb-sheet').hidden && !document.querySelector('#lb-sheet .wan-address').open`), true);

  const bareAddress = new URL(srv).host + '/healthz';
  const addAddress = address => ev(`
    document.getElementById('lb-url').value = ${JSON.stringify(address)};
    document.getElementById('lb-title').value = 'New bookmark';
    document.getElementById('lb-newgroup').value = 'First group';
    document.querySelector('#lb-sheet button[type=submit]').click();
  `);
  await addAddress('not a website');
  assert.equal(await run(`document.querySelector('#lb-url').closest('.fld-group').querySelector('[role=alert]').textContent.length > 0`), true);
  await ev(`
    document.querySelector('#lb-sheet .wan-address summary').click();
    document.getElementById('lb-wan').value = 'ftp://example.test';
  `);
  await addAddress(bareAddress);
  assert.equal(await run(`document.activeElement.id === 'lb-wan' && !!document.getElementById('lb-wan-error').textContent`), true);
  await ev(`document.getElementById('lb-wan').value = '';
    document.getElementById('lb-tags').value = 'Reading list, Docs，Docs';
    document.getElementById('lb-tags').dispatchEvent(new Event('input'));
    document.querySelector('#lb-sheet .tag-entry button').click()`);
  await addAddress(bareAddress);
  assert.equal(await waitFor(c, `!!document.querySelector('main a[href="${srv}/healthz"]')`), true);

  await ev(`document.querySelector('main button.pencil').click()`);
  assert.equal(await run(`!document.querySelector('.inline-edit .wan-address').open`), true);
  assert.deepEqual(await run(`[...document.querySelectorAll('.inline-edit .tag-choices [aria-pressed=true]')].map(b => b.textContent)`), ['Reading list', 'Docs']);
  await ev(`document.querySelector('.inline-edit .tag-choices button').click();
    document.getElementById('lb-edit-tags').value = 'New tag'`);
  await ev("document.querySelector('.inline-edit .danger').click()");
  assert.equal(await run("document.querySelector('.inline-edit .primary').disabled && !!document.querySelector('.inline-edit .armed')"), true);
  await ev("document.querySelector('.inline-edit .cancel').click()");
  assert.equal(await run("!document.querySelector('.inline-edit .primary').disabled && !document.querySelector('.inline-edit .armed')"), true);
  await ev(`
    document.querySelector('.inline-edit .artwork summary').click();
    document.querySelector('.inline-edit input[name=name]').value = 'Edited bookmark';
    document.querySelector('.inline-edit input[name=url]').value = 'example.test/docs';
    document.querySelector('.inline-edit .edit-icon-row button:nth-child(3)').click();
  `);
  assert.equal(await run(`!!document.querySelector('.icpick[role=dialog]')`), true);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: 2, y: 2 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: 2, y: 2 });
  assert.equal(await run(`!document.querySelector('.icpick[role=dialog]') &&
    document.querySelector('.inline-edit input[name=name]').value === 'Edited bookmark'`), true);
  await ev(`
    window.originalEditFetch = window.fetch;
    window.fetch = (url, options) => url === '/api/v1/batch'
      ? Promise.resolve(Response.json({}, { status: 503 }))
      : window.originalEditFetch(url, options);
    document.querySelector('.inline-edit button[type=submit]').click();
  `);
  assert.equal(await waitFor(c, `[...document.querySelectorAll('.inline-edit [role=alert]')].some(node => node.textContent)`), true);
  assert.equal(await run(`document.querySelector('.inline-edit input[name=url]').value === 'https://example.test/docs' &&
    document.querySelector('.inline-edit input[name=name]').value === 'Edited bookmark'`), true);
  await ev(`window.fetch = window.originalEditFetch; document.querySelector('.inline-edit button[type=submit]').click()`);
  assert.equal(await waitFor(c, `document.querySelector('main a[href="https://example.test/docs"] b')?.textContent === 'Edited bookmark'`), true);
  assert.equal(await run(`document.querySelector('main li[data-item]').dataset.tags.trim()`), 'Docs\nNew tag');
  console.log('PASS first-bookmark and import entry points, address completion, and recoverable edit errors');

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] });
  await home();
  assert.equal(await run(`matchMedia('(pointer:coarse)').matches`), true);
  assert.equal(await run(`getComputedStyle(document.querySelector('li[data-item] .pick-chk')).display==='none'`), true);
  await screenshot('mobile-profile');
  await ev(`document.getElementById('lb-prefs-open').click()`);
  await waitFor(c, `!!document.querySelector('#lb-prefs #prefs-pane-look > .prefs-row')`, 8000);
  await screenshot('settings-mobile');
  for (const [spacing, columns] of [['comfortable', 1], ['compact', 2]]) {
    await ev(`document.querySelector('#lb-prefs [name=desktopDensity][value=${spacing}]').click()`);
    assert.equal(await waitFor(c, `document.body.dataset.desktopDensity === '${spacing}'`), true);
    assert.equal(await run(`getComputedStyle(document.querySelector('section[data-gid] .tiles')).gridTemplateColumns.split(' ').length`), columns);
  }
  const settings = await run(`(() => {
    const dialog = document.getElementById('lb-prefs');
    const panes = dialog.querySelector('.prefs-panes');
    const top = selector => dialog.querySelector(selector).getBoundingClientRect().top;
    const closeTop = top('.close');
    const navTop = top('.prefs-nav');
    panes.scrollTop = panes.scrollHeight;
    const light = getComputedStyle(panes).scrollbarColor;
    document.documentElement.dataset.theme = 'dark';
    const dark = getComputedStyle(panes).scrollbarColor;
    document.documentElement.dataset.theme = 'light';
    return {
      scrolled: panes.scrollTop > 0,
      closeFixed: top('.close') === closeTop,
      navFixed: top('.prefs-nav') === navTop,
      fitsWidth: panes.scrollWidth === panes.clientWidth,
      themed: light !== 'auto' && dark !== 'auto' && light !== dark,
    };
  })()`);
  assert.deepEqual(settings, { scrolled: true, closeFixed: true, navFixed: true, fitsWidth: true, themed: true });
  await ev(`document.querySelector('#lb-prefs label[for="prefs-tab-groups"]').click()`);
  assert.equal(await run(`document.querySelector('#lb-prefs .prefs-panes').scrollTop`), 0);
  assert.equal(await run(`(() => {
    const details = document.querySelector('#lb-prefs .prefs-group-del');
    details.open = true;
    const button = details.querySelector('button.danger');
    const style = getComputedStyle(button);
    return button.offsetHeight >= 44 && style.color !== style.backgroundColor &&
      style.backgroundColor !== getComputedStyle(document.querySelector('#lb-prefs .prefs-group-rename')).backgroundColor;
  })()`), true);
  await ev(`document.querySelector('#lb-prefs .close').click()`);
  console.log('PASS settings scroll independently with fixed controls and theme colors');
  const point = await run(`(()=>{const r=document.querySelector('li[data-item]').getBoundingClientRect();return {x:r.left+25,y:r.top+20}})()`);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point }] });
  await sleep(520);
  assert.equal(await run(`document.body.dataset.multi==='on'`), true);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await run(`document.querySelectorAll('li.sel-mark').length`), 1);
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await ev(`document.querySelector('#lb-banner button')?.click()`);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point }] });
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: point.y - 50 }] });
  await sleep(520);
  assert.equal(await run(`document.body.dataset.multi==='on'`), false);
  await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  console.log('PASS touch hold selects; scrolling cancels hold');

  await ev(`document.getElementById('lb-add').click();document.documentElement.style.setProperty('--lb-vh','360px')`);
  const fits = await run(`(()=>{const s=document.getElementById('lb-sheet');const r=s.getBoundingClientRect();const content=s.querySelector('.editor-content');content.scrollTop=content.scrollHeight;const b=document.querySelector('#lb-sheet button[type=submit]').getBoundingClientRect();return {top:r.top,bottom:r.bottom,scroll:content.scrollHeight>content.clientHeight,target:b.height,saveTop:b.top,saveBottom:b.bottom}})()`);
  assert.ok(fits.top >= 0 && fits.bottom <= 360 && fits.scroll && fits.target >= 44 && fits.saveTop >= fits.top && fits.saveBottom <= fits.bottom, JSON.stringify(fits));
  await screenshot('mobile-keyboard-space');
  assert.equal(c.errs.length, 0, JSON.stringify(c.errs));
  console.log('PASS shortened keyboard viewport keeps form scrollable and save target accessible');
} finally {
  await c.close();
}
