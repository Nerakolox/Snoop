import { normalizeDomainFromUrl } from './domain';
import type { FaviconRefresh } from '../shared/messages';

const CACHE = 'snoop-favicons-v1';
const PREFIX = 'https://snoop.invalid/favicons/'; // CacheStorage keys only; never fetched.
const MAX_BYTES = 32 * 1024;
type Attempt = { write?: Promise<void> };
const inFlight = new Map<string, Attempt>();
let queued: Set<string> | undefined;
let channel: BroadcastChannel | undefined;
type IconEvent = { domain: string } | { progress: FaviconRefresh };
const localListeners = new Set<(event: IconEvent) => void>();

// Only extension pages and the service worker can see this origin's broadcasts.
function updates() {
  return channel ??= new BroadcastChannel('snoop-favicon-updates');
}

function emitIconEvent(event: IconEvent) {
  for (const listener of localListeners) {
    try { listener(event); } catch { /* Best-effort local listener. */ }
  }
  updates().postMessage(event);
}

export function onLocalIconEvent(callback: (event: IconEvent) => void) {
  localListeners.add(callback);
  return () => { localListeners.delete(callback); };
}

export function onIconEvent(callback: (event: IconEvent) => void) {
  const receive = (event: MessageEvent<IconEvent>) => callback(event.data);
  updates().addEventListener('message', receive);
  return () => updates().removeEventListener('message', receive);
}

function equal(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

async function pngBytes(response?: Response) {
  if (!response?.ok || Number(response.headers.get('content-length')) > MAX_BYTES) return null;
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength < 33 || buffer.byteLength > MAX_BYTES) return null;

  // The local endpoint may omit the MIME type. Validate the PNG signature and IHDR instead.
  const header = new DataView(buffer);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return null;
  const width = header.getUint32(16), height = header.getUint32(20);
  if (!width || !height || width > 128 || height > 128) return null;
  return new Uint8Array(buffer);
}

async function localIcon(pageUrl: string) {
  const url = new URL(chrome.runtime.getURL('/_favicon/'));
  url.searchParams.set('pageUrl', pageUrl);
  url.searchParams.set('size', '32');
  return pngBytes(await fetch(url.href, { cache: 'no-store', redirect: 'error' }));
}

// Compare with the browser's actual placeholder, not a fixed globe byte count.
let placeholder: ReturnType<typeof localIcon> | undefined;
async function findIcon(origins: string[]) {
  placeholder ??= localIcon('https://snoop.invalid/').catch(() => null);
  const globe = await placeholder;
  if (!globe) { placeholder = undefined; return null; }
  for (const origin of origins) {
    const icon = await localIcon(origin);
    if (icon && !equal(icon, globe)) return icon;
  }
  return null;
}

type Result = 'updated' | 'same' | 'unavailable';
async function storeIcon(domain: string, origins: string[], refresh: boolean): Promise<Result> {
  const previous = inFlight.get(domain);
  if (previous && !refresh) return 'same';
  // A newer favicon event supersedes a pending lookup, but not an unfinished write.
  const attempt: Attempt = { write: previous?.write };
  inFlight.set(domain, attempt);
  try {
    if (attempt.write) await attempt.write;
    const cache = await caches.open(CACHE);
    const key = PREFIX + domain;
    const stored = await cache.match(key);
    if (stored && !refresh) return 'same';
    if (inFlight.get(domain) !== attempt) return 'unavailable';
    const icon = await findIcon(origins);
    if (!icon || inFlight.get(domain) !== attempt) return 'unavailable';

    // Persist pixels only, never the source response, URL or image metadata.
    const bitmap = await createImageBitmap(new Blob([icon], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    try {
      const context = canvas.getContext('2d');
      if (!context) return 'unavailable';
      context.drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
    const png = await canvas.convertToBlob({ type: 'image/png' });
    if (png.size > MAX_BYTES) return 'unavailable';
    const old = await pngBytes(stored);
    if (old && equal(old, new Uint8Array(await png.arrayBuffer()))) return 'same';
    if (inFlight.get(domain) !== attempt) return 'unavailable';
    attempt.write = cache.put(key, new Response(png));
    await attempt.write;
    if (inFlight.has(domain)) emitIconEvent({ domain });
    return 'updated';
  } catch {
    // A missing or broken replacement must not remove a working icon.
    return 'unavailable';
  } finally {
    if (inFlight.get(domain) === attempt) inFlight.delete(domain);
  }
}

export async function rememberFavicon(domain: string, origin: string, refresh = false) {
  if (domain && normalizeDomainFromUrl(origin) === domain) await storeIcon(domain, [origin], refresh);
}

export async function refreshFavicons(domains: Set<string>): Promise<FaviconRefresh> {
  const progress = { total: domains.size, done: 0, updated: 0, unavailable: 0 };
  queued = domains;
  const pending = domains.values();
  async function worker() {
    for (const domain of pending) {
      // History has no subdomain or URL. Look up only local browser entries.
      const result = await storeIcon(domain, [`https://${domain}/`, `https://www.${domain}/`, `http://${domain}/`], true);
      progress.done++;
      if (result === 'updated') progress.updated++;
      if (result === 'unavailable') progress.unavailable++;
      if (progress.done % 8 === 0) emitIconEvent({ progress });
    }
  }
  try {
    emitIconEvent({ progress });
    await Promise.all(Array.from({ length: Math.min(4, domains.size) }, worker));
    return { ...progress, total: progress.done };
  } finally {
    queued = undefined;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export async function readFaviconBase64(domain: string): Promise<string | null> {
  try {
    if (typeof caches === 'undefined') return null;
    if (!domain || normalizeDomainFromUrl(`https://${domain}`) !== domain) return null;
    const cache = await caches.open(CACHE);
    const bytes = await pngBytes(await cache.match(PREFIX + domain));
    return bytes ? bytesToBase64(bytes) : null;
  } catch {
    return null;
  }
}

export async function readFavicon(domain: string): Promise<string | null> {
  const base64 = await readFaviconBase64(domain);
  return base64 ? `data:image/png;base64,${base64}` : null;
}

export async function pruneFavicons(keep: Set<string>): Promise<void> {
  // A concurrent refresh must not recreate icons for just-deleted records.
  if (queued) for (const domain of queued) if (!keep.has(domain)) queued.delete(domain);
  // Invalidate pending attempts before draining writes already handed to CacheStorage.
  const writes: Promise<void>[] = [];
  for (const [domain, attempt] of inFlight) {
    if (keep.has(domain)) continue;
    inFlight.delete(domain);
    if (attempt.write) writes.push(attempt.write);
  }
  await Promise.allSettled(writes);
  try {
    if (!keep.size) {
      await caches.delete(CACHE);
      return;
    }
    const cache = await caches.open(CACHE);
    const keys = await cache.keys();
    await Promise.all(keys.filter(key => !keep.has(key.url.slice(PREFIX.length))).map(key => cache.delete(key)));
  } catch { /* Best-effort cleanup. */ }
}
