// A disposable, unpacked extension in Chromium. No ordinary user profile or real sites.
import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { reloadExtension } from '../../scripts/reload-extension.mjs';

const temp = await mkdtemp(join(tmpdir(), 'snoop-extension-'));
const profile = join(temp, 'profile');
const dist = join(temp, 'extension');
const development = process.argv.includes('--dev');
const offline = process.argv.includes('--offline');
const offlineOrigin = 'chrome-extension://igaieaoenbhagdmbffjnhemifofchbgi/';
const options = { channel: 'chromium', headless: !process.argv.includes('--headed'),
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`] };
const exceptions = [];
let context, origin;

async function open(firstRun = false) {
  context = await chromium.launchPersistentContext(profile, options);
  context.setDefaultTimeout(8000);
  context.on('weberror', error => exceptions.push(error.error().message));
  const icon = await readFile(join(dist, 'icons', '32.png'));
  const replacement = await readFile(join(dist, 'icons', '16.png'));
  await context.route(/^https?:/, route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('.png')) return route.fulfill({ contentType: 'image/png',
      body: pathname === '/replacement.png' ? replacement : icon });
    const href = pathname === '/' ? '/replacement.png' : '/icon.png';
    return route.fulfill({ contentType: 'text/html', body:
      `<title>Private page title</title><link rel="icon" href="${href}">Offline fixture` });
  });
  // After a browser restart an already registered MV3 worker can remain asleep
  // until the dashboard requests its first snapshot. Its origin stays fixed.
  if (!origin) {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    origin = new URL('/', worker.url()).href;
    assert.equal(origin === 'chrome-extension://nofjpdpgmhlckijdgcpdclcncmngdial/', development);
    assert.equal(origin === offlineOrigin, offline);
  }
  const page = await context.newPage();
  await page.goto(new URL('/dashboard.html', origin).href);
  if (firstRun) {
    const enable = page.getByRole('button', { name: '开启网站计时' });
    await enable.waitFor();
    const before = await context.newPage();
    await before.goto('https://untracked.example.org/no-consent');
    const initial = await message(page, 'get_status');
    assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['nativeMessaging'] })), false);
    assert.equal((await message(page, 'sync_status')).phase, 'off');
    assert.equal(initial.settings.onboarded, false);
    assert.equal(initial.settings.paused, true);
    assert.equal(initial.current.context, null);
    assert.equal(initial.current.session, null);
    await before.close();
    await page.bringToFront();
    await enable.click();
    assert.equal((await message(page, 'get_status')).settings.paused, false);
    console.log('✓ Fresh profile starts paused; no site context or history before opt-in');
  }
  await page.locator(firstRun ? '.web-quiet' : '.web-hero').waitFor();
  return page;
}

// Hold a real response until the next range is displayed. No wall-clock assumptions about IndexedDB.
async function checkRangeMotion(page) {
  const original = await page.locator('.web-hero').elementHandle();
  await page.evaluate(() => {
    const send = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = async message => {
      if (message.type !== 'get_timeline') return send(message);
      chrome.runtime.sendMessage = send;
      const response = await send(message);
      await new Promise(resolve => { window.releaseRange = resolve; });
      return response;
    };
    document.querySelector('.web-dates .web-segmented').addEventListener('transitionrun', event => {
      if (event.propertyName === 'transform' && event.pseudoElement === '::before') window.pillMoved = true;
    });
  });
  await page.getByRole('button', { name: '月', exact: true }).click();
  await page.waitForFunction(() => !!window.releaseRange && window.pillMoved);
  assert.ok(await original.evaluate(node => node.isConnected && !!node.closest('[inert]')));
  assert.equal(await page.getByText('正在读取网站记录…').count(), 0);
  await page.getByRole('button', { name: '周', exact: true }).click();
  await page.getByRole('button', { name: '时长趋势' }).waitFor();
  await page.evaluate(() => window.releaseRange());
  await page.locator('.flow-layers .motion-out').waitFor({ state: 'detached' });
  assert.ok(await original.evaluate(node => node.isConnected && !node.closest('[inert]')));
  assert.equal(await page.locator('.flow-slot').count(), 7);
  assert.equal(await page.getByRole('button', { name: '柱状图' }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: '面积图' }).click();
  const ink = await page.locator('.motion-in .flow-ink').elementHandle();
  await ink.evaluate(node => node.addEventListener('transitionrun', event => {
    if (event.propertyName === 'd') window.curveMoved = true;
  }));
  await page.getByRole('button', { name: '小时分布' }).click();
  await page.waitForFunction(() => window.curveMoved);
  assert.ok(await ink.evaluate(node => node.isConnected));
  assert.equal(await page.locator('.flow-slot').count(), 24);
  console.log('✓ Delayed range retains inert chart; latest range wins, indicator slides and graph morphs in place');
}

async function cachedIcons(page) {
  return page.evaluate(async () => {
    const cache = await caches.open('snoop-favicons-v1');
    return (await cache.keys()).map(request => request.url).sort();
  });
}

async function cachedIcon(page, domain) {
  return page.evaluate(async domain => {
    const cache = await caches.open('snoop-favicons-v1');
    const response = await cache.match(`https://snoop.invalid/favicons/${domain}`);
    if (!response) return null;
    return 'data:image/png;base64,' + btoa(String.fromCharCode(...new Uint8Array(await response.arrayBuffer())));
  }, domain);
}

async function waitForIcon(page, domain, previous = null) {
  for (let tries = 0; tries < 40; tries++) {
    const icon = await cachedIcon(page, domain);
    if (icon && icon !== previous) return icon;
    await delay(100);
  }
  assert.fail(`Missing local icon for ${domain}`);
}

async function message(page, type, fields = {}) {
  const reply = await page.evaluate(m => chrome.runtime.sendMessage(m), { type, ...fields });
  assert.ok(reply?.ok, `${type}: ${reply?.error}`);
  return reply.data;
}

// Exercise the built dashboard and service worker without registering an OS Host.
// The Rust peer and receiver are covered separately by test:desktop.
async function checkPairing(page) {
  const worker = context.serviceWorkers()[0];
  await page.evaluate(() => { chrome.permissions.request = async () => true; });
  const card = page.locator('.st-desktop');

  // Verify the real Chromium MV3 condition: before nativeMessaging is granted at
  // worker startup, connectNative is absent and manual connect persists a reload
  // marker and triggers chrome.runtime.reload() instead of reporting missing_host.
  assert.equal(await worker.evaluate(() => typeof chrome.runtime.connectNative), 'undefined');
  const queriedSettings = await worker.evaluate(async () => {
    const base = chrome.runtime.getURL('dashboard.html');
    const tabs = await chrome.tabs.query({ url: `${base}*` });
    return tabs.map(tab => tab.url);
  });
  assert.ok(queriedSettings.some(url => url?.endsWith('/dashboard.html#settings')));
  await worker.evaluate(() => {
    chrome.permissions.contains = async () => true;
    self.reloadCalls = 0;
    chrome.runtime.reload = () => { self.reloadCalls++; };
  });
  await card.getByRole('button', { name: '连接 Snoop' }).click();
  await card.getByText('连接中').waitFor();
  assert.equal(await worker.evaluate(() => self.reloadCalls), 1);
  assert.equal(await card.locator('.st-error').count(), 0);
  const marker = await worker.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('snoop-browser-extension');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction('syncMeta').objectStore('syncMeta').get('sync');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => { open.result.close(); resolve(req.result?.pendingConnectReload ?? null); };
    };
  }));
  assert.ok(marker && Number.isFinite(marker.at) && Number.isInteger(marker.windowId) && marker.windowId >= 0 &&
    Number.isInteger(marker.index) && marker.index >= 0);
  await card.getByRole('button', { name: '取消' }).click();
  await card.getByRole('button', { name: '连接 Snoop' }).waitFor();
  const clearedMarker = await worker.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('snoop-browser-extension');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction('syncMeta').objectStore('syncMeta').get('sync');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => { open.result.close(); resolve(req.result?.pendingConnectReload ?? null); };
    };
  }));
  assert.equal(clearedMarker, null);
  console.log('✓ Missing connectNative persists tab-aware reload marker and triggers one-shot reload without missing_host');

  await worker.evaluate(() => {
    chrome.permissions.contains = async () => true;
    chrome.runtime.connectNative = name => {
      self.hostName = name;
      self.sent = [];
      let reply;
      const connection = { protocolVersion: 1, connectionId: 'a'.repeat(32) };
      const stream = { ...connection, streamId: 'b'.repeat(32),
        rules: { rulesVersion: 1, paused: false, ignoredDomains: [] } };
      return {
        onMessage: { addListener(listener) { reply = listener; } },
        onDisconnect: { addListener() {} },
        disconnect() {},
        postMessage(request) {
          self.sent.push(request.type);
          if (request.type === 'hello') reply({ ...connection, type: 'welcome', desktopId: 'c'.repeat(32) });
          else if (request.type === 'pair') reply({ ...connection, type: 'pending', code: '001234' });
          else if (request.type === 'pairStatus') reply({ ...stream, type: 'ready', sourceId: 'd'.repeat(32),
            token: 'e'.repeat(64), ackedThrough: 0 });
          else if (request.type === 'batch') reply({ ...stream, type: 'ack', ackedThrough: request.items.at(-1).seq });
          else reply({ ...stream, type: 'state' });
        },
      };
    };
  });
  await card.getByRole('button', { name: '连接 Snoop' }).click();
  await card.getByText('001234').waitFor();
  const scope = card.getByRole('combobox');
  await scope.waitFor();
  assert.equal(await scope.inputValue(), 'future');
  await scope.selectOption('all');
  await card.getByText(/可同步 [1-9]/).waitFor();
  assert.deepEqual(await worker.evaluate(() => self.sent), ['hello', 'pair', 'pairStatus']);
  assert.equal(await worker.evaluate(() => self.hostName), development ? 'org.feedra.snoop.dev.browser' : 'org.feedra.snoop.browser');
  await scope.selectOption('future');
  await card.getByRole('button', { name: '确认同步' }).click();
  await card.getByRole('button', { name: '补传历史' }).click();
  assert.equal(await worker.evaluate(() => self.sent.includes('batch')), false);
  await scope.selectOption('all');
  await card.getByRole('button', { name: '确认补传' }).click();
  await card.getByText(/最近确认/).waitFor();
  assert.equal(await worker.evaluate(() => self.sent.includes('batch')), true);
  await card.getByRole('button', { name: '断开连接' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '断开连接' }).click();
  await card.getByRole('button', { name: '连接 Snoop' }).waitFor();
  assert.equal((await message(page, 'sync_status')).bound, false);
  console.log('✓ Isolated Host selection, pairing UI, default future-only consent and explicit history upload');
}

async function waitForDomain(page, expected) {
  for (let tries = 0; tries < 30; tries++) {
    const status = await message(page, 'get_status');
    if ((status.current.session?.domain ?? null) === expected) return;
    await delay(100);
  }
  assert.fail(`Expected active domain: ${expected}`);
}

// Run on the reset profile. Hold one real observation across two more tab activations.
async function checkForegroundBoundaries(page) {
  const tabs = [];
  for (const host of ['example.org', 'example.com', 'example.net', 'alice.github.io']) {
    const tab = await context.newPage();
    await tab.goto(`https://${host}/`);
    tabs.push(tab);
  }
  const [a, ignored, b, c] = tabs;
  await a.bringToFront();
  await message(page, 'ignore_domain', { domain: 'example.com' });
  await message(page, 'set_paused', { paused: false });
  await waitForDomain(page, 'example.org');
  const worker = context.serviceWorkers()[0];
  await worker.evaluate(() => {
    const original = chrome.idle.queryState;
    self.readStarted = new Promise((started, reject) => {
      const timeout = setTimeout(() => reject(new Error('No activation observed')), 8000);
      chrome.idle.queryState = async seconds => {
        clearTimeout(timeout);
        chrome.idle.queryState = original;
        const state = original(seconds);
        await new Promise(resolve => { self.releaseRead = resolve; started(); });
        return state;
      };
    });
  });
  await ignored.bringToFront();
  await worker.evaluate(() => self.readStarted);
  const beforeB = await worker.evaluate(() => Date.now());
  await b.bringToFront();
  const beforeC = await worker.evaluate(() => Date.now());
  await c.bringToFront();
  await worker.evaluate(() => self.releaseRead());
  await waitForDomain(page, 'alice.github.io');
  const active = (await message(page, 'get_status')).current.session;
  assert.ok(active.startedAt >= beforeC, 'the final tab must not inherit earlier activations');
  const rows = await message(page, 'get_timeline', { range: { from: 0, to: active.startedAt } });
  assert.deepEqual(rows.map(row => row.domain), ['example.org', 'example.net']);
  assert.ok(rows[0].endedAt <= beforeB && rows[1].startedAt >= beforeB, 'ignored time stays unassigned');
  console.log('✓ A blocked observation preserves rapid tab order and excludes the ignored interval');

  const opened = context.waitForEvent('page');
  await c.evaluate(() => { window.open('https://popup.example.net/', 'fixture', 'popup,width=460,height=470'); });
  const popup = await opened;
  await popup.waitForLoadState('load');
  await popup.bringToFront();
  assert.equal(await worker.evaluate(async () => (await chrome.windows.getLastFocused()).type), 'popup');
  await waitForDomain(page, null);
  const beforeReturn = await worker.evaluate(() => Date.now());
  await popup.close();
  await c.bringToFront();
  await waitForDomain(page, 'alice.github.io');
  assert.ok((await message(page, 'get_status')).current.session.startedAt >= beforeReturn);
  const after = await message(page, 'get_timeline', { range: { from: active.startedAt, to: beforeReturn } });
  assert.deepEqual(after.map(row => row.domain), ['alice.github.io']);
  console.log('✓ A web popup stops tracking and returning to the parent starts a new session');
}

try {
  await cp(resolve(development ? 'dist-dev' : offline ? 'dist-offline' : 'dist'), dist, { recursive: true });
  const page = await open(true);
  const tab = await context.newPage();
  await tab.goto('https://docs.example.com/private?secret=secret');
  await waitForDomain(page, 'example.com');
  const original = await waitForIcon(page, 'example.com');
  await tab.locator('link[rel=icon]').evaluate(link => { link.href = '/replacement.png'; });
  const changed = await waitForIcon(page, 'example.com', original);
  console.log('✓ A live favicon change updates the active site’s cached icon');
  assert.deepEqual(await cachedIcons(page), ['https://snoop.invalid/favicons/example.com']);
  const other = await context.newPage();
  await other.goto('https://alice.github.io/path');
  await waitForDomain(page, 'alice.github.io');
  assert.equal(await waitForIcon(page, 'alice.github.io'), original);
  await tab.bringToFront();
  await waitForDomain(page, 'example.com');
  await delay(150);
  // In headed macOS Chrome the parent window loses focus to the toolbar popup.
  const priorSession = (await message(page, 'get_status')).current.session;
  assert.equal(priorSession?.domain, 'example.com');
  await context.serviceWorkers()[0].evaluate(() => chrome.action.openPopup());
  await page.waitForFunction(() => chrome.extension.getViews({ type: 'popup' })[0]?.document
    .querySelector('.web-now-site')?.textContent.includes('docs.example.com'), null, { polling: 50 });
  await page.waitForFunction(() => {
    const image = chrome.extension.getViews({ type: 'popup' })[0]?.document.querySelector('.web-now-site .web-mark img');
    return image?.src.startsWith('data:image/png;base64,') && image.naturalWidth > 0;
  }, null, { polling: 50 });
  assert.deepEqual((await message(page, 'get_status')).current.session, priorSession);
  await page.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0].close());
  await page.waitForFunction(() => !chrome.extension.getViews({ type: 'popup' }).length);
  assert.deepEqual((await message(page, 'get_status')).current.session, priorSession);
  console.log('✓ Opening and closing the toolbar keeps the original session start time');
  await context.serviceWorkers()[0].evaluate(() => chrome.action.openPopup());
  await page.waitForFunction(() => chrome.extension.getViews({ type: 'popup' })[0]?.document
    .querySelector('.web-now-site button'), null, { polling: 50 });
  const size = await page.evaluate(() => {
    const popup = chrome.extension.getViews({ type: 'popup' })[0];
    const surface = popup.document.querySelector('.web-popup');
    const now = surface.querySelector('.web-now');
    const result = { width: popup.innerWidth, height: popup.innerHeight,
      radius: parseFloat(popup.getComputedStyle(surface).borderTopLeftRadius),
      inset: surface.getBoundingClientRect().left, cardRadius: parseFloat(popup.getComputedStyle(now).borderTopLeftRadius),
      cardHeight: now.offsetHeight, overflow: surface.scrollHeight - surface.clientHeight, clock: now.querySelector('time')?.textContent };
    now.querySelector('button').click();
    return result;
  });
  assert.equal(size.width, 366);
  assert.ok(size.height > 0 && size.height <= 600);
  assert.ok(size.inset > 0 && size.radius >= 20 && size.cardRadius >= 14);
  assert.equal(size.overflow, 0);
  assert.match(size.clock, /^\d+:\d{2}:\d{2}$/);
  console.log('✓ Real toolbar: inset rounded surface, live clock and no clipped controls');
  await page.waitForFunction(() => chrome.extension.getViews({ type: 'popup' })[0]?.document
    .querySelector('.web-ignore-choices button:last-child'), null, { polling: 50 });
  assert.equal(await page.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0].document
    .querySelector('.web-now').offsetHeight), size.cardHeight);
  await page.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0].document
    .querySelector('.web-ignore-choices button:last-child').click());
  await waitForDomain(page, null);
  await page.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0]?.close());
  assert.deepEqual((await message(page, 'get_status')).settings.ignoredDomains, ['*.example.com']);
  console.log('✓ Toolbar popup shows the active hostname and can ignore the entire site');
  await other.bringToFront();
  await waitForDomain(page, 'alice.github.io');
  await message(page, 'set_paused', { paused: true });
  await waitForDomain(page, null);
  // While paused Chromium learns the replacement, but the tracker must not cache it.
  await other.goto('https://alice.github.io/');
  await page.waitForFunction(async () => (await chrome.tabs.query({ active: true }))[0]?.favIconUrl?.endsWith('/replacement.png'));
  await other.goto('https://paused.example.org/');
  await waitForDomain(page, null);
  await page.bringToFront();
  assert.deepEqual(await cachedIcons(page), ['https://snoop.invalid/favicons/alice.github.io', 'https://snoop.invalid/favicons/example.com']);
  await page.reload();
  await page.locator('.web-rank .web-mark img[src^="data:image/png"]').first().waitFor();
  console.log('✓ Local favicon capture, site-only cache keys, toolbar and ranking display');
  const aliceIcon = page.locator('.web-rank').filter({ hasText: 'alice.github.io' }).locator('img');
  assert.equal(await aliceIcon.getAttribute('src'), original);
  const settingsPage = await context.newPage();
  await settingsPage.goto(new URL('/dashboard.html#settings', page.url()).href);
  await settingsPage.getByRole('button', { name: '刷新网站图标' }).click();
  await settingsPage.getByText(/已检查 2 个网站，更新 1 个图标/).waitFor();
  assert.equal(await cachedIcon(page, 'example.com'), changed); // Only the subdomain has a favicon.
  assert.equal(await cachedIcon(page, 'alice.github.io'), changed);
  await settingsPage.close();
  await page.bringToFront();
  await page.waitForFunction(src => document.querySelector('.rank-row:has([href="#site/alice.github.io"]) img')?.src === src, changed);
  const again = await message(page, 'refresh_favicons');
  assert.deepEqual(again, { total: 2, done: 2, updated: 0, unavailable: 1 });
  console.log('✓ Manual refresh updates open dashboards, keeps existing icons on misses and skips unchanged pixels');
  const details = { format: 'json', summary: false };
  const raw = await message(page, 'export_data', { options: details });
  assert.doesNotMatch(raw, /secret|private|paused|windowId|tabId|docs\.example|title|favicon|base64|icon\.png/i);
  const payload = JSON.parse(raw);
  const { segments } = payload;
  // A real window can lose and regain focus during tab creation. Check all domain
  // switches, independently of those segment boundaries and the popup assertion above.
  const visits = segments.filter((row, i) => row.domain !== segments[i - 1]?.domain).map(row => row.domain);
  assert.deepEqual(visits, ['example.com', 'alice.github.io', 'example.com', 'alice.github.io']);
  assert.ok(segments.every((s, i) => !i || s.startedAt >= segments[i - 1].endedAt));
  const range = { from: segments[0].startedAt, to: segments.at(-1).endedAt };
  const stats = await message(page, 'get_site_stats', { range });
  assert.equal(stats.length, 2);
  assert.equal(stats.reduce((n, row) => n + row.durationMs, 0), segments.reduce((n, row) => n + row.endedAt - row.startedAt, 0));
  console.log('✓ Real tab activation, private suffixes, pause/ignore, serialized non-overlapping history');

  await assert.rejects(message(page, 'delete_data', { options: { range: { from: 1, to: 0 } } }));
  assert.equal((await message(page, 'get_timeline', { range })).length, segments.length);
  assert.equal(await message(page, 'delete_data', { options: { all: true } }), segments.length);
  assert.equal((await message(page, 'get_timeline', { range })).length, 0);
  assert.deepEqual(await cachedIcons(page), []);
  assert.deepEqual(await message(page, 'refresh_favicons'), { total: 0, done: 0, updated: 0, unavailable: 0 });
  assert.equal((await message(page, 'import_data', { payload })).imported, segments.length);
  assert.equal((await message(page, 'import_data', { payload })).imported, 0);
  const restoredIcons = await message(page, 'refresh_favicons');
  assert.equal(restoredIcons.updated, 1);
  assert.equal(await cachedIcon(page, 'alice.github.io'), changed);
  const [first] = segments;
  assert.ok(first.endedAt - first.startedAt > 4);
  await message(page, 'delete_data', { options: { domain: first.domain, range: {
    from: first.startedAt + 1, to: first.endedAt - 1,
  } } });
  const remaining = await message(page, 'get_timeline', { range: { from: first.startedAt, to: first.endedAt } });
  assert.deepEqual(remaining.map(row => row.durationMs), [1, 1]);
  console.log('✓ Restore, deduplication, invalid deletion rejection and exact interval splitting');

  await page.reload();
  await page.locator('.web-rank').first().waitFor();
  const slots = page.locator('.flow-slot');
  const currentHour = await page.evaluate(() => new Date().getHours());
  const chosen = slots.nth(currentHour);
  await chosen.hover();
  await page.locator('.flow-tip').waitFor();
  // 单击一小时进入时间线并放大到那一刻，提示里的“返回”恢复原页面。
  await chosen.click();
  await page.locator('.web-swimlanes').waitFor();
  const hourStart = await page.evaluate(() => new Date().setMinutes(0, 0, 0));
  assert.equal(new URL(page.url()).searchParams.get('win'), `${hourStart}-${hourStart + 3_600_000}`);
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await page.locator('.web-ranking').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('win'), null);
  const edge = currentHour ? [currentHour - 1, currentHour] : [0, 1];
  const pressEdge = async () => { await chosen.focus(); await page.keyboard.press(currentHour ? 'Shift+ArrowLeft' : 'Shift+ArrowRight'); };
  const reset = page.getByRole('button', { name: '清除时段筛选', exact: true });
  await pressEdge();
  await reset.waitFor();
  assert.equal(new URL(page.url()).searchParams.get('slice'), `hour.${edge[0]}.${edge[1]}`);
  await page.reload();
  await reset.waitFor();
  // 点排行只在当前页选中，再点取消；箭头进入详情。
  const firstSliceSite = page.locator('.web-rank').first();
  await firstSliceSite.click();
  assert.equal(await firstSliceSite.getAttribute('aria-pressed'), 'true');
  assert.ok(new URL(page.url()).searchParams.get('site'));
  await firstSliceSite.click();
  assert.equal(await firstSliceSite.getAttribute('aria-pressed'), 'false');
  await page.locator('.rank-open').first().click();
  await page.locator('.web-detail-actions').waitFor();
  assert.equal(await page.getByText('删除所选日期的记录', { exact: true }).count(), 0);
  await page.goBack();
  await page.locator('.web-ranking').waitFor();
  await reset.waitFor();
  assert.equal(new URL(page.url()).searchParams.get('slice'), `hour.${edge[0]}.${edge[1]}`);
  await pressEdge();
  assert.equal(await page.locator('.flow-slot[aria-pressed=true]').count(), 2);
  await page.keyboard.press('Escape');
  await reset.waitFor({ state: 'detached' });
  const rect = await page.locator('.flow-plot').boundingBox();
  const move = index => page.mouse.move(rect.x + rect.width * (index + .5) / 24, rect.y + rect.height / 2);
  await move(21); await page.mouse.down(); await move(3); await page.mouse.up();
  await reset.waitFor();
  assert.equal(new URL(page.url()).searchParams.get('slice'), 'hour.3.21');
  await reset.click();
  await page.getByRole('button', { name: '柱状图' }).click();
  await page.locator('.flow-ink rect').first().waitFor();
  // 手记一次列出全部条目，不再翻页，也不重复排行里的结论。
  const journal = page.getByRole('complementary', { name: '猫咪手记' });
  for (const label of ['最长的一次停留', '片段最多的网站', '最早的浏览记录']) {
    await journal.getByText(label, { exact: true }).waitFor();
  }
  assert.equal(await journal.getByText('停留最久的网站', { exact: true }).count(), 0);
  const byCount = page.getByRole('group', { name: '停留构成指标' }).getByRole('button', { name: '片段' });
  await byCount.click();
  assert.equal(await byCount.getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: '单次最长', exact: true }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.motion-out').first().waitFor({ state: 'detached' });
  assert.equal(await page.locator('.flow-ink').evaluate(node => getComputedStyle(node).animationName), 'none');
  await page.getByRole('button', { name: '面积图' }).click();
  assert.equal(await page.locator('.motion-out').count(), 0);
  await page.getByRole('button', { name: '柱状图' }).click();
  assert.equal(await page.locator('.web-navigation').evaluate(node => getComputedStyle(node, '::before').transitionDuration), '0s');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  console.log('✓ Chart scrubbing, reverse drag, keyboard range, reset, reload, stories and reduced motion');
  await checkRangeMotion(page);
  await page.getByRole('searchbox').fill('alice');
  const ranked = page.getByRole('link', { name: '查看 alice.github.io 详情' });
  const [detail] = await Promise.all([context.waitForEvent('page'), ranked.click({ button: 'middle' })]);
  await detail.bringToFront();
  await detail.getByRole('heading', { name: 'alice.github.io' }).waitFor();
  assert.equal(await detail.getByRole('button', { name: '周', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('searchbox').inputValue(), 'alice');
  await detail.close();
  await page.bringToFront();
  await ranked.click();
  await page.getByRole('heading', { name: 'alice.github.io' }).waitFor();
  await page.goBack();
  await page.getByRole('searchbox').waitFor();
  assert.equal(await page.getByRole('searchbox').inputValue(), 'alice');
  await page.reload();
  assert.equal(await page.getByRole('searchbox').inputValue(), 'alice');
  assert.equal(await page.getByRole('button', { name: '周', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.goForward();
  await page.getByRole('heading', { name: 'alice.github.io' }).waitFor();
  console.log('✓ Website filters, browser back/forward and refresh preserve the selected period and search');
  await page.evaluate(() => { location.hash = '#site/docs.example.com'; });
  await page.getByRole('heading', { name: '浏览概览' }).waitFor();
  assert.equal(await page.getByText('无法读取网站记录').count(), 0);
  await page.locator('nav a[href="#timeline"]').click();
  await page.locator('.web-track').first().waitFor();
  await page.locator('nav a[href="#compare"]').click();
  const picked = side => page.getByRole('button', { name: `选择网站 ${side}，` }).textContent();
  const previous = await picked('A');
  await page.getByRole('button', { name: '交换网站' }).click();
  assert.notEqual(await picked('A'), previous);
  assert.equal(await picked('B'), previous);
  await page.reload();
  assert.equal(await picked('B'), previous);
  // 换网站属于筛选，不占历史记录：后退直接回到时间线。
  await page.goBack();
  await page.locator('.web-swimlanes').waitFor();
  console.log('✓ Middle-click opens a separate detail tab; site comparison survives refresh');
  await page.locator('nav a[href="#settings"]').click();
  // Decline the optional request in the fixture so no OS Host is invoked.
  await page.evaluate(() => {
    const request = chrome.permissions.request;
    chrome.permissions.request = async fields => {
      chrome.permissions.request = request;
      window.requestedPermissions = fields.permissions;
      return false;
    };
  });
  await page.getByRole('button', { name: '连接 Snoop', exact: true }).click();
  await page.getByText(/未授权本机通信/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.requestedPermissions), ['nativeMessaging']);
  assert.equal((await message(page, 'sync_status')).phase, 'off');
  console.log('✓ Desktop sharing remains off when the optional communication request is declined');
  await page.getByLabel('忽略规则', { exact: true }).fill('docs.example.org');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await page.getByRole('button', { name: '移除忽略规则 docs.example.org' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出 JSON' }).click()]);
  const backup = JSON.parse(await readFile(await file.path(), 'utf8'));
  assert.equal(backup.segments.length, segments.length + 1);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '选择文件', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  await page.getByText(/导入完成：新增 0 条/).waitFor();
  await page.locator('label').filter({ hasText: '汇总' }).click();
  await page.locator('label').filter({ hasText: 'CSV' }).click();
  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出 CSV' }).click()]);
  const summary = await readFile(await csv.path(), 'utf8');
  assert.equal(summary.split('\r\n').length, 3);
  assert.ok(summary.startsWith('domain,durationMs,segmentCount,share'));
  await page.locator('label').filter({ hasText: 'UTC' }).click();
  await page.getByText(/按UTC显示时间/).waitFor();
  assert.equal((await message(page, 'get_status')).settings.timeZone, 'UTC');
  await page.locator('select').selectOption('7');
  await page.getByRole('dialog').getByText(/桌面端的副本仍会保留/).waitFor();
  await page.getByRole('button', { name: '仅保留 7 天' }).click();
  await page.getByText('已改为保留最近 7 天的记录。').waitFor();
  const manifest = JSON.parse(await readFile(join(dist, 'manifest.json'), 'utf8'));
  await page.locator('.st-about').getByText(`v${manifest.version}`, { exact: true }).waitFor();
  assert.equal(await page.locator('.st-about .st-badge').count(), development ? 1 : 0);
  console.log('✓ Dashboard, search, details, timeline, comparison, settings, CSV/JSON download, file import and UTC');
  const popup = await context.newPage();
  await popup.goto(new URL('/popup.html', page.url()).href);
  assert.equal(await popup.locator('.web-version').textContent(),
    development ? `v${manifest.version} dev` : `v${manifest.version}`);
  await popup.getByRole('button', { name: '恢复采集' }).click();
  await popup.getByRole('button', { name: '暂停采集' }).waitFor();
  const tabs = context.pages().length;
  await popup.getByRole('link', { name: '查看完整统计' }).click();
  await page.waitForURL(/dashboard\.html#overview$/);
  assert.ok(context.pages().length <= tabs, 'the popup reuses the open dashboard tab');
  console.log('✓ Popup links reuse the open dashboard tab');
  await context.close();
  const fresh = await open();
  const settings = (await message(fresh, 'get_status')).settings;
  assert.equal(settings.paused, false);
  assert.equal(settings.retentionDays, 7);
  assert.equal(settings.timeZone, 'UTC');
  assert.deepEqual(settings.ignoredDomains, ['*.example.com']);
  assert.equal((await message(fresh, 'get_timeline', { range })).length, backup.segments.length);
  // Simulate a rebuild in-place at the same URL and version, not a clean install.
  // Exercise the dev launcher's actual reload path, leaving dist/ untouched.
  await appendFile(join(dist, 'background.js'), '\nself.snoopRebuilt = true;\n');
  await reloadExtension(context, new URL('/', fresh.url()).href);
  await context.close();
  const upgraded = await open();
  assert.equal(await context.serviceWorkers()[0].evaluate(() => self.snoopRebuilt), true);
  assert.equal((await message(upgraded, 'get_timeline', { range })).length, backup.segments.length);
  assert.equal((await message(upgraded, 'refresh_favicons')).total, 2);
  console.log('✓ Rebuilt extension runs the new worker, keeps history and refreshes icons');
  await upgraded.locator('nav a[href="#settings"]').click();
  await checkPairing(upgraded);
  await upgraded.locator('label').filter({ hasText: '重置插件' }).click();
  await upgraded.getByRole('button', { name: '重置插件', exact: true }).click();
  await upgraded.getByRole('dialog').getByText(/桌面端的副本仍会保留/).waitFor();
  await upgraded.getByRole('dialog').getByRole('button', { name: '取消' }).click();
  assert.equal((await message(upgraded, 'get_timeline', { range })).length, backup.segments.length);
  await upgraded.getByRole('button', { name: '重置插件', exact: true }).click();
  await upgraded.getByRole('dialog').getByRole('button', { name: '重置插件' }).click();
  await upgraded.getByText(/设置已重置，采集已暂停/).waitFor();
  assert.equal((await message(upgraded, 'get_status')).settings.paused, true);
  assert.equal((await message(upgraded, 'get_status')).settings.timeZone, 'local');
  assert.deepEqual((await message(upgraded, 'get_status')).settings.ignoredDomains, []);
  assert.equal((await message(upgraded, 'get_timeline', { range })).length, 0);
  assert.deepEqual(exceptions, []);
  console.log('✓ Popup controls, persistent settings and history after restart, reset');
  await checkForegroundBoundaries(upgraded);
  assert.deepEqual(exceptions, []);
} finally {
  await context?.close();
  await rm(temp, { recursive: true });
}
