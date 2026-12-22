import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { exportData } from "../src/analytics";
import { ExtensionDatabase } from "../src/core/database";
import {
  domainMatchesIgnored,
  normalizeDomainFromUrl,
  normalizeDomainInput,
  normalizeSiteFromUrl,
  sortAndNormalizeIgnoredDomains,
} from "../src/core/domain";
import { readFavicon } from "../src/core/favicon";
import { History } from "../src/core/history";
import { ActivityTracker } from "../src/core/tracker";
import { DATA_SCHEMA_VERSION } from "../src/shared/constants";
import type { ActiveSession, ExtensionSettings, SiteSegment } from "../src/shared/types";

class MemoryStore {
  settings?: ExtensionSettings;
  active: ActiveSession | null = null;
  segments: SiteSegment[] = [];
  writes = 0;
  failNext = false;

  async getSettings(defaults: ExtensionSettings) { return structuredClone(this.settings ?? defaults); }
  async putSettings(settings: ExtensionSettings) { this.settings = structuredClone(settings); }
  async getRuntime() { return { key: "active-session", activeSession: structuredClone(this.active) }; }
  async putRuntime(next: ActiveSession | null, segment?: SiteSegment) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("transaction aborted");
    }
    this.writes++;
    this.active = next ? { ...next, windowId: -1, tabId: -1 } : null;
    if (segment) this.segments.push(structuredClone(segment));
  }
  async latestSegmentEnd() { return this.segments.reduce((max, row) => Math.max(max, row.endedAt), 0); }
  intervals() { return this.segments.map(({ domain, startedAt, endedAt }) => [domain, startedAt, endedAt]); }
}

function mockGlobal(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else Reflect.deleteProperty(globalThis, key);
  });
}

const enabled: ExtensionSettings = {
  onboarded: true, paused: false, trackIncognito: false, ignoredDomains: [], retentionDays: null, timeZone: "local",
};

function fixture(t: TestContext) {
  const store = new MemoryStore();
  store.settings = structuredClone(enabled);
  const clock = { now: 1000 };
  const idle = { state: "active", intervals: [] as number[] };
  const win = { id: 1, type: "normal" as string | undefined, focused: true, state: "normal", incognito: false };
  const tab = {
    id: 2, windowId: 1, active: true, incognito: false,
    url: "https://docs.github.com/private?secret=1#hash", pendingUrl: "",
  };
  const popups: { windowId: number }[] = [];
  mockGlobal(t, "chrome", {
    runtime: {
      getURL: (path: string) => `chrome-extension://snoop/${path}`,
      getContexts: async (filter: chrome.runtime.ContextFilter) => {
        assert.deepEqual(filter, { contextTypes: ["POPUP"], incognito: false, documentUrls: ["chrome-extension://snoop/popup.html"] });
        return popups;
      },
    },
    idle: { queryState: async (seconds: number) => { idle.intervals.push(seconds); return idle.state; } },
    windows: { getLastFocused: async () => ({ ...win }) },
    tabs: { query: async () => [{ ...tab }] },
  });
  const start = async () => {
    const tracker = new ActivityTracker(store, () => clock.now);
    await tracker.initialize();
    return tracker;
  };
  return { store, clock, idle, win, tab, popups, start };
}

test("URL normalization handles private suffixes, IDNA and local/unsupported URLs", () => {
  assert.deepEqual(normalizeSiteFromUrl("https://WWW.Alice.GitHub.IO.:8443/foo?bar#hash"), {
    domain: "alice.github.io", host: "www.alice.github.io",
  });
  assert.equal(normalizeDomainFromUrl("https://api.shop.co.uk"), "shop.co.uk");
  assert.equal(normalizeDomainFromUrl("https://bücher.de"), "xn--bcher-kva.de");
  for (const url of [undefined, "not a URL", "about:blank", "edge://settings", "chrome://history",
    "chrome-extension://abc/site", "file:///tmp/readme", "http://localhost:8000", "https://a.localhost",
    "https://127.1", "https://[::1]", "http://192.168.1.1", "https://co.uk", "https://github.io",
    "https://a..github.com", "https://intranet", "https://foo_bad.com/", "https://_bad.com"]) {
    assert.equal(normalizeDomainFromUrl(url), null, url);
  }
});

test("rules preserve the exact host, with root-inclusive wildcards only on label boundaries", () => {
  const rules = sortAndNormalizeIgnoredDomains(["Docs.GitHub.com.", "https://docs.github.com/path", "*.GITHUB.io", "*.Example.COM"]);
  assert.deepEqual(rules, ["*.example.com", "docs.github.com"]);
  assert.equal(normalizeDomainInput("www.example.com:8080"), "www.example.com");
  assert.equal(normalizeDomainInput("*.*.example.com"), null);
  assert.equal(domainMatchesIgnored("foo.docs.github.com", rules), false);
  assert.equal(domainMatchesIgnored("docs.github.com", rules), true);
  assert.equal(domainMatchesIgnored("docs.github.com", ["github.com"]), false);
  assert.equal(domainMatchesIgnored("github.com", ["*.github.com"]), true);
  assert.equal(domainMatchesIgnored("api.docs.github.com", ["*.github.com"]), true);
  assert.equal(domainMatchesIgnored("notgithub.com", ["*.github.com"]), false);
});

test("first use and defer never query the active tab or start a session before opt-in", async (t) => {
  const { start, store, clock, idle } = fixture(t);
  store.settings = undefined;
  const tracker = await start();
  assert.equal(tracker.getSettings().onboarded, false);
  assert.equal(tracker.getSettings().paused, true);
  await tracker.reconcile();
  assert.equal((await tracker.getCurrentActivity()).context, null);
  assert.equal((await tracker.setPaused(true)).onboarded, true);
  clock.now = 5000;
  const deferred = await start();
  await deferred.reconcile();
  assert.equal((await deferred.getCurrentActivity()).session, null);
  assert.equal(idle.intervals.length, 0);
  assert.equal(store.writes, 0);
  await deferred.setPaused(false);
  assert.equal(deferred.getActiveSession()?.startedAt, clock.now);
  assert.deepEqual(await deferred.getCurrentActivity(), {
    context: { domain: "github.com", host: "docs.github.com" },
    session: { domain: "github.com", startedAt: 5000 }, observedAt: 5000,
  });
  clock.now = 7000;
  await deferred.setPaused(true);
  assert.deepEqual(store.intervals(), [["github.com", 5000, 7000]]);
});

test("ignored hosts are visible only while unpaused; settings preserve timezone and never enable incognito", async (t) => {
  const { start, clock, store, tab } = fixture(t);
  const tracker = await start();
  assert.equal(tracker.getSettings().timeZone, "local");
  await tracker.replaceSettings({ timeZone: "UTC", trackIncognito: true });
  clock.now = 2000;
  await tracker.setIgnoredDomains(["docs.github.com"]);
  const ignored = await tracker.getCurrentActivity();
  assert.equal(ignored.context?.domain, "github.com");
  assert.equal(ignored.context?.host, "docs.github.com");
  assert.equal(ignored.session, null);
  clock.now = 3000;
  tab.url = "https://gist.github.com/";
  await tracker.reconcile();
  clock.now = 4000;
  await tracker.setPaused(true);
  assert.equal((await tracker.getCurrentActivity()).context, null);
  assert.equal(tracker.getActiveSession(), null);
  await tracker.setIgnoredDomains(["*.github.com"]);
  await tracker.setPaused(false);
  assert.equal(tracker.getActiveSession(), null);
  assert.equal(tracker.getSettings().trackIncognito, false);
  assert.equal(store.settings?.trackIncognito, false);
  assert.equal((await start()).getSettings().timeZone, "UTC");
  assert.equal((await tracker.replaceSettings({ timeZone: "local" })).timeZone, "local");
  assert.deepEqual(store.intervals(), [["github.com", 1000, 2000], ["github.com", 3000, 4000]]);
});

test("queued observations bind the site to event time even across same-tab navigations and ignored hosts", async (t) => {
  const { start, clock, store, tab } = fixture(t);
  store.settings!.ignoredDomains = ["private.example.com"];
  const tracker = await start();
  const capture = (at: number, host: string) => {
    clock.now = at;
    tab.url = `https://${host}/`;
    return tracker.prepareObservation({ windowId: tab.windowId, tabId: tab.id });
  };
  const queue = [capture(2000, "docs.example.com"), capture(3000, "private.example.com"),
    capture(4000, "example.org")];
  clock.now = 5000;
  for (const commit of queue) await commit();
  await tracker.stop(clock.now);
  assert.deepEqual(store.intervals(), [
    ["github.com", 1000, 2000], ["example.com", 2000, 3000], ["example.org", 4000, 5000],
  ]);
});

test("an outdated activation cannot backdate its successor; a background window cannot interrupt it", async (t) => {
  const { start, clock, store, tab } = fixture(t);
  const tracker = await start();
  clock.now = 2000;
  tab.id = 4;
  tab.url = "https://example.org/";
  await tracker.prepareObservation({ windowId: tab.windowId, tabId: 3 })();
  assert.equal(tracker.getActiveSession(), null);
  clock.now = 3000;
  await tracker.prepareObservation({ windowId: tab.windowId, tabId: tab.id })();
  clock.now = 4000;
  await tracker.prepareObservation({ windowId: 42, tabId: 7 })();
  await tracker.stop(5000);
  assert.deepEqual(store.intervals(), [["github.com", 1000, 2000], ["example.org", 3000, 5000]]);
});

test("capturing an event respects consent both before probing and when committing", async (t) => {
  const { clock, store, idle, tab } = fixture(t);
  store.settings = undefined;
  const tracker = new ActivityTracker(store, () => clock.now);
  const cold = tracker.prepareObservation();
  await tracker.initialize();
  await cold();
  const paused = tracker.prepareObservation();
  assert.equal(idle.intervals.length, 0);
  clock.now = 2000;
  await tracker.setPaused(false);
  await paused();
  assert.equal(tracker.getActiveSession()?.startedAt, 2000);
  clock.now = 3000;
  tab.url = "https://example.org/";
  const pending = tracker.prepareObservation();
  await tracker.setPaused(true);
  await pending();
  assert.equal(tracker.getActiveSession(), null);
  assert.deepEqual(store.intervals(), [["github.com", 2000, 3000]]);
});

test("one atomic write per switch; no host in runtime or identifiers in history, retry after failure", async (t) => {
  const { start, clock, store, tab } = fixture(t);
  const tracker = await start();
  assert.ok(store.active && !("host" in store.active));
  const original = tracker.getActiveSession();
  const writes = store.writes;
  clock.now = 1500;
  tab.id++;
  tab.url = "https://bob.github.io/project";
  store.failNext = true;
  await assert.rejects(tracker.reconcile(), /transaction aborted/);
  assert.deepEqual(tracker.getActiveSession(), original);
  assert.equal(store.segments.length, 0);
  await tracker.reconcile();
  assert.equal(store.writes, writes + 1);
  assert.equal(store.active?.domain, "bob.github.io");
  assert.ok(!("host" in store.active));
  assert.deepEqual(Object.keys(store.segments[0]).sort(), [
    "createdAt", "domain", "endedAt", "id", "incognito", "schemaVersion", "startedAt",
  ]);
  tab.url = "https://github.com";
  clock.now = 1600;
  await tracker.reconcile();
  await tracker.stop(1700);
  await tracker.stop(1750);
  assert.deepEqual(store.intervals(), [
    ["github.com", 1000, 1500], ["bob.github.io", 1500, 1600], ["github.com", 1600, 1700],
  ]);
});

test("idle reading counts, locked and incognito windows/tabs never expose site context", async (t) => {
  const { start, idle, win, tab, store, clock } = fixture(t);
  const tracker = await start();
  idle.state = "idle";
  await tracker.reconcile(3000);
  idle.state = "locked";
  assert.equal((await tracker.getCurrentActivity(4000)).context, null);
  assert.equal(store.active, null);
  assert.deepEqual(idle.intervals, [60, 60, 60]);
  idle.state = "active";
  clock.now = 5000;
  await tracker.reconcile();
  tab.incognito = true;
  assert.equal((await tracker.getCurrentActivity(6000)).context, null);
  tab.incognito = false;
  win.incognito = true;
  assert.equal((await tracker.getCurrentActivity(7000)).context, null);
  assert.deepEqual(store.intervals(), [["github.com", 1000, 4000], ["github.com", 5000, 6000]]);
});

test("a web popup cuts off timing and returning to the original tab never backfills the gap", async (t) => {
  const { start, win, tab, store } = fixture(t);
  const tracker = await start();
  const parent = { ...win };
  const originalTab = { ...tab };
  // A window.open popup can have a focused, active HTTPS tab even on the same site.
  win.type = "popup";
  tab.windowId = win.id = 3;
  tab.id = 4;
  await tracker.reconcile(2000);
  assert.equal(store.active, null);
  assert.deepEqual(store.intervals(), [["github.com", 1000, 2000]]);
  assert.deepEqual(await tracker.getCurrentActivity(3000), { context: null, session: null, observedAt: 3000 });

  Object.assign(win, parent);
  Object.assign(tab, originalTab);
  await tracker.reconcile(5000);
  assert.equal(tracker.getActiveSession()?.startedAt, 5000);
  await tracker.stop(6000);
  assert.deepEqual(store.intervals(), [["github.com", 1000, 2000], ["github.com", 5000, 6000]]);
});

test("non-normal and unknown window types fail closed even with a toolbar popup", async (t) => {
  const { start, win, popups } = fixture(t);
  const tracker = await start();
  for (const type of ["app", "devtools", "unknown", undefined]) {
    win.type = type;
    assert.equal((await tracker.getCurrentActivity(2000)).context, null, String(type));
  }
  win.type = "popup";
  win.focused = false;
  popups.push({ windowId: -1 });
  assert.equal((await tracker.getCurrentActivity(3000)).context, null);
});

test("the toolbar popup preserves the active segment without treating other windows as focused", async (t) => {
  const { start, win, popups, store } = fixture(t);
  const tracker = await start();
  win.focused = false;
  popups.push({ windowId: -1 });
  await tracker.reconcile(2000);
  assert.equal((await tracker.getCurrentActivity(3000)).session?.startedAt, 1000);
  popups[0].windowId = win.id;
  assert.equal((await tracker.getCurrentActivity(4000)).session?.startedAt, 1000);
  popups[0].windowId = win.id + 1;
  assert.equal((await tracker.getCurrentActivity(5000)).context, null);
  popups[0].windowId = -1;
  win.state = "minimized";
  assert.equal((await tracker.getCurrentActivity(6000)).context, null);
  win.state = "normal";
  popups.length = 0;
  assert.equal((await tracker.getCurrentActivity(7000)).context, null);
  assert.deepEqual(store.intervals(), [["github.com", 1000, 5000]]);
});

test("lost focus, minimized, pending navigation and mismatched windows fail closed", async (t) => {
  const { start, win, tab, store } = fixture(t);
  const tracker = await start();
  win.focused = false;
  await tracker.reconcile(2000);
  win.focused = true;
  win.state = "minimized";
  await tracker.reconcile(3000);
  win.state = "normal";
  tab.pendingUrl = "https://example.com/";
  await tracker.reconcile(4000);
  tab.pendingUrl = "";
  tab.windowId++;
  await tracker.reconcile(5000);
  assert.equal(tracker.getActiveSession(), null);
  assert.deepEqual(store.intervals(), [["github.com", 1000, 2000]]);
});

test("recent worker restart resumes, browser startup cuts off at the last confirmed observation", async (t) => {
  const { start, clock, store, win, tab } = fixture(t);
  const first = await start();
  await first.reconcile(2000);
  assert.equal(store.active?.tabId, -1);
  assert.equal(store.active?.windowId, -1);
  tab.windowId = win.id = 12;
  tab.id = 34;
  clock.now = 5000;
  const worker = await start();
  assert.equal(worker.getActiveSession()?.startedAt, 1000);
  assert.equal(worker.getActiveSession()?.tabId, 34);
  assert.equal(worker.getActiveSession()?.windowId, 12);
  assert.equal(store.active?.tabId, -1);
  assert.equal(store.active?.windowId, -1);
  await worker.reconcile(7000);
  clock.now = 9000;
  const browser = await start();
  await browser.recoverFromBrowserStartup();
  assert.deepEqual(store.intervals(), [["github.com", 1000, 7000]]);
  assert.equal(store.active?.startedAt, 9000);
});

test("masked IDs are not permission to bridge different domains or a long alarm gap", async (t) => {
  const { start, clock, store, tab } = fixture(t);
  const first = await start();
  await first.reconcile(31_000);
  tab.url = "https://bob.github.io";
  clock.now = 61_000;
  const second = await start();
  await second.reconcile(91_000);
  clock.now = 181_001;
  const third = await start();
  assert.deepEqual(store.intervals(), [["github.com", 1000, 31_000], ["bob.github.io", 61_000, 91_000]]);
  assert.equal(third.getActiveSession()?.startedAt, clock.now);
});

test("IndexedDB round trip: repeated 30s worker wakes rebind live IDs without persisting them", async (t) => {
  mockGlobal(t, "indexedDB", new IDBFactory());
  const { clock, tab } = fixture(t);
  const db = new ExtensionDatabase();
  await db.putSettings(enabled);
  for (let i = 0; i < 6; i++) {
    clock.now = 1000 + i * 30_000;
    tab.id++;
    const tracker = new ActivityTracker(new ExtensionDatabase(), () => clock.now);
    await tracker.initialize();
    await tracker.reconcile();
    assert.equal(tracker.getActiveSession()?.tabId, tab.id);
    assert.deepEqual((await db.getRuntime())?.activeSession, {
      domain: "github.com", startedAt: 1000, lastObservedAt: clock.now,
      incognito: false, windowId: -1, tabId: -1,
    });
    if (i === 5) await tracker.stop(clock.now + 1000);
  }
  assert.equal((await db.getRuntime())?.activeSession, null);
  const segments = await db.listSegments();
  assert.equal(segments.length, 1);
  assert.equal(segments[0].endedAt - segments[0].startedAt, 151_000);
  assert.equal("tabId" in segments[0] || "windowId" in segments[0] || "host" in segments[0], false);
});

test("worker wake revalidates focus, ignores private persisted sessions and sanitizes old settings", async (t) => {
  const { start, clock, store, win } = fixture(t);
  const tracker = await start();
  await tracker.reconcile(2000);
  store.settings = { ...tracker.getSettings(), trackIncognito: true };
  const legacy = { ...store.active!, incognito: true };
  clock.now = 3000;
  win.focused = false;
  await start();
  assert.deepEqual(store.intervals(), [["github.com", 1000, 2000]]);
  assert.equal(store.settings.trackIncognito, false);
  store.active = legacy;
  assert.equal((await start()).getActiveSession(), null);
  assert.equal(store.active, null);
  assert.equal(store.segments.length, 1);
});

test("sleep/forward jumps split even on the same tab, backward jumps never overlap the new interval", async (t) => {
  const { start, clock, store } = fixture(t);
  const tracker = await start();
  await tracker.reconcile(31_000);
  clock.now = 3_600_000;
  const worker = await start();
  assert.equal(store.active?.startedAt, clock.now);
  await worker.reconcile(3_660_000);
  await worker.reconcile(7_200_000);
  await worker.reconcile(7_210_000);
  await worker.reconcile(7_205_000);
  await worker.stop(7_206_000);
  assert.deepEqual(store.intervals(), [
    ["github.com", 1000, 31_000], ["github.com", 3_600_000, 3_660_000],
    ["github.com", 7_200_000, 7_205_000], ["github.com", 7_205_000, 7_206_000],
  ]);
});

test("checkpoint restarts only eligible sessions; stop never reopens or restores deleted time", async (t) => {
  const { start, store, idle } = fixture(t);
  const tracker = await start();
  const writes = store.writes;
  await tracker.checkpoint(2000);
  assert.equal(store.writes, writes + 1);
  assert.equal(store.active?.startedAt, 2000);
  assert.deepEqual(store.intervals(), [["github.com", 1000, 2000]]);
  store.segments.length = 0;
  await tracker.stop(3000);
  await tracker.checkpoint(3500);
  assert.equal(store.active, null);
  await tracker.reconcile(4000);
  idle.state = "locked";
  await tracker.checkpoint(5000);
  assert.equal(store.active, null);
  assert.deepEqual(store.intervals(), [["github.com", 2000, 3000], ["github.com", 4000, 5000]]);
});

test("onWindowFocusLost preserves the session only while the toolbar popup owns focus", async (t) => {
  const { start, win, popups, store } = fixture(t);
  const tracker = await start();
  // macOS blurs the parent window when opening the toolbar popup.
  win.focused = false;
  popups.push({ windowId: -1 });
  await tracker.onWindowFocusLost(2000);
  assert.equal(tracker.getActiveSession()?.startedAt, 1000);
  assert.equal(tracker.getActiveSession()?.lastObservedAt, 2000);
  assert.equal(store.segments.length, 0);
  // A popup belonging to a different window must not keep this window alive.
  popups[0].windowId = win.id + 1;
  await tracker.onWindowFocusLost(3000);
  assert.equal(tracker.getActiveSession(), null);
  // Without an open popup, window blur is authoritative even if Chrome already refocused.
  popups.length = 0;
  win.focused = true;
  await tracker.reconcile(4000);
  assert.equal(tracker.getActiveSession()?.startedAt, 4000);
  await tracker.onWindowFocusLost(5000);
  assert.equal(tracker.getActiveSession(), null);
  assert.deepEqual(store.intervals(), [["github.com", 1000, 3000], ["github.com", 4000, 5000]]);
});

test("clock rollback behind committed history closes active sessions cleanly without overlaps", async (t) => {
  const { start, clock, store } = fixture(t);
  const tracker = await start();
  await tracker.stop(5000);
  // Behind committed watermark (5000) with no active session: never open an overlapping session.
  clock.now = 4000;
  await tracker.reconcile(4000);
  assert.equal(tracker.getActiveSession(), null);
  // Resume once clock reaches the watermark, then roll back mid-session.
  clock.now = 5000;
  await tracker.reconcile(5000);
  clock.now = 6000;
  await tracker.reconcile(6000);
  clock.now = 4500;
  await tracker.reconcile(4500);
  assert.equal(tracker.getActiveSession(), null);
  assert.equal(store.segments.at(-1)?.endedAt, 6000);
  assert.equal(store.segments.at(-1)?.createdAt, 6000);
  // A restarted worker must also load the watermark from storage and stay closed until clock catches up.
  clock.now = 5500;
  const worker = await start();
  assert.equal(worker.getActiveSession(), null);
  clock.now = 6500;
  await worker.reconcile(6500);
  await worker.stop(7000);
  assert.deepEqual(store.intervals(), [
    ["github.com", 1000, 5000], ["github.com", 5000, 6000], ["github.com", 6500, 7000],
  ]);
  const exported = JSON.parse(exportData(store.segments, { format: "json", summary: false }, { now: 7000 }));
  assert.equal(exported.segments.length, 3);
});

test("History caps stale or rolled-back live projections, avoids out-of-range splitId collisions and tolerates NTP rollback on export", async (t) => {
  mockGlobal(t, "indexedDB", new IDBFactory());
  mockGlobal(t, "IDBKeyRange", IDBKeyRange);
  const { clock } = fixture(t);
  const db = new ExtensionDatabase();
  await db.putSettings(enabled);
  const tracker = new ActivityTracker(db, () => clock.now);
  await tracker.initialize();
  const history = new History(db, tracker, () => clock.now);

  // Fresh active session projects up to now, while a >90s gap caps at lastObservedAt.
  await tracker.reconcile(10_000);
  clock.now = 25_000;
  assert.deepEqual(await history.stats({ from: 0, to: 100_000 }), [
    { domain: "github.com", durationMs: 24_000, segmentCount: 1, share: 1 },
  ]);
  clock.now = 500_000;
  assert.deepEqual(await history.stats({ from: 0, to: 1_000_000 }), [
    { domain: "github.com", durationMs: 9_000, segmentCount: 1, share: 1 },
  ]);
  // Backward clock clamps to Math.min(now, lastObservedAt) and omits if <= startedAt.
  clock.now = 6_000;
  assert.deepEqual(await history.stats({ from: 0, to: 100_000 }), [
    { domain: "github.com", durationMs: 5_000, segmentCount: 1, share: 1 },
  ]);
  clock.now = 500;
  assert.deepEqual(await history.stats({ from: 0, to: 100_000 }), []);

  // Commit [1000, 20_000], then simulate a slight NTP rollback right before export.
  clock.now = 20_000;
  await tracker.stop(20_000);
  clock.now = 19_500;
  const exported = JSON.parse(await history.export({ format: "json", summary: false }));
  assert.equal(exported.exportedAt, 20_000);
  assert.equal(exported.segments.length, 1);

  // Deleting all segments resets the watermark so tracking can resume immediately at 19_500.
  assert.equal(await history.delete({ all: true }), 1);
  await tracker.reconcile(19_500);
  assert.equal(tracker.getActiveSession()?.startedAt, 19_500);
  await tracker.stop(19_500);

  // Range export avoids colliding with an out-of-range split:<from>:0 segment in IndexedDB.
  const seg = (id: string, startedAt: number, endedAt: number): SiteSegment => ({
    id, domain: "example.com", startedAt, endedAt, createdAt: endedAt,
    incognito: false, schemaVersion: DATA_SCHEMA_VERSION,
  });
  await db.applyChanges([], [seg("a", 0, 30), seg("split:10:0", 60, 80)]);
  clock.now = 100;
  const sliced = JSON.parse(await history.export({ format: "json", summary: false, range: { from: 10, to: 30 } }));
  assert.deepEqual(sliced.segments, [seg("split:10:1", 10, 30)]);
});

test("readFavicon encodes near-32KB PNGs via chunked base64", async (t) => {
  const bytes = new Uint8Array(30_000);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(8, 13);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, 32);
  view.setUint32(20, 32);
  for (let i = 24; i < bytes.length; i++) bytes[i] = i & 0xff;
  mockGlobal(t, "caches", {
    open: async () => ({
      match: async (key: string) => (key === "https://snoop.invalid/favicons/example.com" ? new Response(bytes) : undefined),
    }),
  });
  const dataUrl = await readFavicon("example.com");
  assert.ok(dataUrl);
  assert.ok(dataUrl.startsWith("data:image/png;base64,"));
  const decoded = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
  assert.deepEqual(new Uint8Array(decoded), bytes);
});
