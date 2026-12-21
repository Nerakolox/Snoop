export async function reloadExtension(context, origin) {
  const pages = context.pages().filter(page => page.url().startsWith(origin));
  // Restarting Chrome alone reuses the registered MV3 worker from the profile.
  // Reload the unpacked extension first, keeping a blank tab while Chrome closes
  // extension pages. The next launch uses the same extension ID and IndexedDB.
  const dashboard = pages.find(page => page.url().startsWith(`${origin}dashboard.html`));
  const url = dashboard && new URL(dashboard.url());
  await context.newPage();
  const control = dashboard ?? pages[0] ?? await context.newPage();
  if (!pages.length) await control.goto(`${origin}dashboard.html`);
  await Promise.all([
    control.waitForEvent('close', { timeout: 5000 }),
    control.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 0); }),
  ]);
  return url ? url.search + url.hash : '';
}
