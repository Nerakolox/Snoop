import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { IDBFactory } from "fake-indexeddb";
import { ExtensionDatabase } from "../src/core/database";
import {
  domainMatchesIgnored,
  normalizeDomainFromUrl,
  normalizeDomainInput,
  normalizeSiteFromUrl,
  sortAndNormalizeIgnoredDomains,
} from "../src/core/domain";
import { ActivityTracker } from "../src/core/tracker";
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
  const win = { id: 1, focused: true, state: "normal", incognito: false };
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
