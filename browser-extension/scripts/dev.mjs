import { watch } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { reloadExtension } from './reload-extension.mjs';

// Keep development builds and browser data out of both dist/ and the user's profile.
const dir = await mkdtemp(join(tmpdir(), 'snoop-dev-'));
const outDir = join(dir, 'extension');
const profile = join(dir, 'profile');
const watchers = [];
let context, origin, timer, workerCode;
let pending = Promise.resolve();
let stopping = false;

async function stop() {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  for (const watcher of watchers) watcher.close();
  try {
    await pending;
    await context?.close();
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function launch(route = '') {
  const browser = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: process.argv.includes('--headless'), viewport: null,
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    args: [`--disable-extensions-except=${outDir}`, `--load-extension=${outDir}`],
  });
  context = browser;
  browser.on('close', () => { if (context === browser) void stop(); });
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker', { timeout: 10000 });
  origin = new URL('/', worker.url()).href;
  const page = browser.pages()[0] ?? await browser.newPage();
  await page.goto(`${origin}dashboard.html${route}`);
  await page.locator('.welcome-actions, .web-dashboard').first().waitFor({ timeout: 10000 });
  console.log(`[Snoop] 已打开 ${page.url()}，保存源码后自动更新，Ctrl+C 停止。`);
}

async function rebuild(restart) {
  if (stopping) return;
  await build({ mode: 'development', logLevel: 'error', build: {
    outDir, emptyOutDir: true, minify: false, sourcemap: 'inline',
  } });
  if (stopping) return;
  // A UI edit may also change an import shared with the background worker.
  const code = await readFile(join(outDir, 'background.js'), 'utf8');
  restart ||= code !== workerCode;
  workerCode = code;
  if (!context) return launch();
  if (!restart) {
    const pages = context.pages().filter(page => page.url().startsWith(origin));
    await Promise.all(pages.map(page => page.reload()));
    console.log('[Snoop] 界面已刷新，工具栏弹窗重新打开后生效。');
    return;
  }
  const route = await reloadExtension(context, origin);
  const previous = context;
  context = undefined;
  await previous.close();
  if (!stopping) await launch(route);
}

let restart = false;
function schedule(background) {
  restart ||= background;
  clearTimeout(timer);
  timer = setTimeout(() => {
    const full = restart;
    restart = false;
    pending = pending.then(() => rebuild(full)).catch(error => {
      restart ||= full;
      console.error('[Snoop] 更新失败，修正并保存后将重试：', error);
    });
  }, 150);
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.once('SIGHUP', stop);
watchers.push(watch('src', { recursive: true }, (_, file) => schedule(!/^ui(?:-entry|-styles)?[/\\]/.test(file))));
watchers.push(watch('public', { recursive: true }, () => schedule(true)));
watchers.push(watch('.', (_, file) => {
  if (['manifest.json', 'package.json', 'vite.config.ts'].includes(file)) schedule(true);
  if (file === 'dashboard.html' || file === 'popup.html') schedule(false);
}));
pending = rebuild(true).catch(error => {
  console.error(error.message);
  if (error.message.includes("Executable doesn't exist")) console.error('请先执行 npx playwright-core install chromium');
  process.exitCode = 1;
  void stop();
});
