import { DATA_SCHEMA_VERSION, MAX_OBSERVATION_GAP_MS, MIN_SEGMENT_DURATION_MS } from "../shared/constants";
import type {
  ActivityContext,
  ActiveSession,
  CurrentActivity,
  ExtensionSettings,
  SiteSegment,
} from "../shared/types";
import { rememberFavicon } from "./favicon";
import type { ExtensionDatabase } from "./database";
import { DEFAULT_SETTINGS, effectiveSettings, type DesktopRules } from "../sync/storage";
import {
  domainMatchesIgnored,
  normalizeDomainFromUrl,
  normalizeSiteFromUrl,
  sortAndNormalizeIgnoredDomains,
} from "./domain";

type TrackerStore = Pick<
  ExtensionDatabase,
  "getSettings" | "putSettings" | "getRuntime" | "putRuntime" | "latestSegmentEnd"
> & Partial<Pick<ExtensionDatabase, "getDesktopRules" | "getMaintenance" | "putDesktopRules" | "disconnectSync">>;
type LiveSite = ActivityContext & { iconOrigin?: string };
type Transition = "observe" | "wake" | "startup" | "checkpoint";

function normalizeSettings(input: Partial<ExtensionSettings>, previous = DEFAULT_SETTINGS): ExtensionSettings {
  const days = input.retentionDays === undefined ? previous.retentionDays : input.retentionDays;
  const onboarded = (input.onboarded ?? previous.onboarded) === true;
  return {
    onboarded,
    paused: !onboarded || (input.paused ?? previous.paused) !== false,
    trackIncognito: false,
    ignoredDomains: sortAndNormalizeIgnoredDomains(input.ignoredDomains ?? previous.ignoredDomains),
    retentionDays: days !== null && Number.isSafeInteger(days) && days > 0 ? days : null,
    timeZone: input.timeZone === "UTC" || input.timeZone === "local" ? input.timeZone : previous.timeZone,
  };
}

function canRestore(session: ActiveSession): boolean {
  const masked = session.windowId === -1 && session.tabId === -1;
  const bound = Number.isSafeInteger(session.windowId) && session.windowId >= 0 &&
    Number.isSafeInteger(session.tabId) && session.tabId >= 0;
  return session.incognito === false &&
    (masked || bound) &&
    Number.isSafeInteger(session.startedAt) && session.startedAt >= 0 &&
    Number.isSafeInteger(session.lastObservedAt) && session.lastObservedAt >= session.startedAt &&
    typeof session.domain === "string" && normalizeDomainFromUrl(`https://${session.domain}`) === session.domain;
}

// Never spread a live context into storage: it also contains the full hostname.
function sessionFrom(context: ActivityContext, startedAt: number, lastObservedAt: number): ActiveSession {
  return {
    domain: context.domain,
    incognito: false,
    windowId: context.windowId,
    tabId: context.tabId,
    startedAt,
    lastObservedAt,
  };
}

export class ActivityTracker {
  private settings = DEFAULT_SETTINGS;
  private desktopRules: DesktopRules | null = null;
  private activeSession: ActiveSession | null = null;
  private watermark = 0;
  private initialized = false;

  public constructor(
    private readonly database: TrackerStore,
    private readonly now: () => number = Date.now,
  ) {}

  public async initialize(at = this.now()): Promise<void> {
    if (this.initialized) return;
    const stored = await this.database.getSettings(DEFAULT_SETTINGS);
    this.settings = normalizeSettings(stored);
    this.desktopRules = await this.database.getDesktopRules?.() ?? null;
    if (stored.trackIncognito || !stored.timeZone) await this.database.putSettings(this.settings);
    this.watermark = await this.database.latestSegmentEnd();

    const saved = (await this.database.getRuntime())?.activeSession;
    if (saved && (this.settings.paused || !canRestore(saved) || saved.startedAt < this.watermark)) {
      // Never revive a session without permission or turn private tabs into history.
      await this.database.putRuntime(null);
    } else if (saved) {
      this.activeSession = saved;
      if (this.desktopRules?.paused) {
        // The rule may have committed just before the worker stopped. Preserve
        // only the already observed prefix and keep collection paused.
        await this.transition(null, saved.lastObservedAt, "observe");
      }
    }
    // A saved deletion intent takes priority over opening or extending a session.
    if (!await this.database.getMaintenance?.()) await this.observe(at, "wake");
    this.initialized = true;
  }

  /** Refresh the committed high-water mark after history deletions or imports. */
  public async syncWatermark(): Promise<void> {
    this.watermark = await this.database.latestSegmentEnd();
  }

  public getSettings(): ExtensionSettings {
    return { ...this.settings, ignoredDomains: [...this.settings.ignoredDomains] };
  }

  public getEffectiveSettings(): ExtensionSettings {
    return effectiveSettings(this.settings, this.desktopRules);
  }

  public async reloadSettings(): Promise<void> {
    this.settings = normalizeSettings(await this.database.getSettings(DEFAULT_SETTINGS));
    this.desktopRules = await this.database.getDesktopRules?.() ?? null;
  }

  public getActiveSession(): ActiveSession | null {
    return this.activeSession ? { ...this.activeSession } : null;
  }

  public async getCurrentActivity(observedAt = this.now()): Promise<CurrentActivity> {
    const context = await this.observe(observedAt, "observe");
    const session = this.activeSession;
    // Tab/window IDs are used only inside the tracker, not in extension messages.
    return {
      context: context && { domain: context.domain, host: context.host },
      session: session && { domain: session.domain, startedAt: session.startedAt },
      observedAt,
    };
  }

  // Start browser reads at event delivery, not after earlier IndexedDB writes.
  // Only the returned commit runs in the queue, so out-of-order replies cannot reorder time.
  public prepareObservation(
    expected?: chrome.tabs.OnActivatedInfo,
    iconTabId?: number,
    at = this.now(),
  ): () => Promise<void> {
    if (!this.initialized || this.getEffectiveSettings().paused) {
      // No tab queries before consent; still bind the timestamp at enqueue time.
      return () => this.reconcile(at, iconTabId);
    }
    const snapshot = this.getCurrentContext(expected);
    return async () => { await this.observe(at, "observe", iconTabId, snapshot); };
  }

  public async reconcile(observedAt = this.now(), iconTabId?: number): Promise<void> {
    await this.observe(observedAt, "observe", iconTabId);
  }

  public async recoverFromBrowserStartup(at = this.now()): Promise<void> {
    await this.observe(at, "startup");
  }

  /** Split before deletion, retention or import so history cannot be written back later. */
  public async checkpoint(now = this.now()): Promise<void> {
    if (this.activeSession) await this.observe(now, "checkpoint");
  }

  /** A focus-loss event is authoritative, even if Chrome already reports a new window. */
  public async stop(now = this.now()): Promise<void> {
    await this.transition(null, now, "observe");
  }

  /** Window blur stops tracking unless our toolbar popup took focus (e.g. on macOS). */
  public async onWindowFocusLost(now = this.now()): Promise<void> {
    if (!this.getEffectiveSettings().paused && (await this.getPopupContexts()).length > 0) {
      await this.reconcile(now);
      return;
    }
    await this.stop(now);
  }

  public async setPaused(paused: boolean, at = this.now()): Promise<ExtensionSettings> {
    return this.replaceSettings({ paused, onboarded: true }, at);
  }

  public async setIgnoredDomains(ignoredDomains: string[], at = this.now()): Promise<ExtensionSettings> {
    return this.replaceSettings({ ignoredDomains }, at);
  }

  public async replaceSettings(next: Partial<ExtensionSettings>, at = this.now()): Promise<ExtensionSettings> {
    const settings = normalizeSettings(next, this.settings);
    await this.database.putSettings(settings);
    this.settings = settings;
    await this.reconcile(at);
    return this.getSettings();
  }

  public async applyDesktopRules(streamId: string, snapshot: DesktopRules, at = this.now()): Promise<void> {
    if (!this.database.putDesktopRules) throw new Error("同步存储不可用");
    this.desktopRules = await this.database.putDesktopRules(streamId, snapshot);
    await this.reconcile(at);
  }

  public async disconnectSync(at = this.now()): Promise<void> {
    if (!this.database.disconnectSync) throw new Error("同步存储不可用");
    await this.database.disconnectSync();
    this.desktopRules = null;
    await this.reconcile(at);
  }

  private async getPopupContexts(): Promise<chrome.runtime.ExtensionContext[]> {
    try {
      return await chrome.runtime.getContexts?.({
        contextTypes: ["POPUP"],
        incognito: false,
        documentUrls: [chrome.runtime.getURL("popup.html")],
      }) ?? [];
    } catch {
      return [];
    }
  }

  private async getCurrentContext(expected?: chrome.tabs.OnActivatedInfo): Promise<LiveSite | null> {
    try {
      // Don't wait for idle/focus before asking for the active tab: it may already have changed.
      const [idle, win, tabs] = await Promise.all([
        chrome.idle.queryState(60),
        chrome.windows.getLastFocused({ populate: false }),
        chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: "normal" }),
      ]);
      if (idle === "locked") return null; // Idle alone can just mean reading.
      if (win.type !== "normal" || win.id === undefined || win.id < 0 || win.incognito || win.state === "minimized") return null;
      if (!win.focused) {
        // On macOS our toolbar popup takes focus from its parent window. Chrome
        // reports windowId -1 for that popup, but the parent remains last-focused.
        const popups = await this.getPopupContexts();
        if (!popups.some(popup => popup.windowId === win.id || popup.windowId === -1)) return null;
      }
      const tab = tabs[0];
      if (tabs.length !== 1 || tab.windowId !== win.id || tab.id === undefined || tab.id < 0 ||
          tab.active === false || tab.incognito !== false || tab.pendingUrl) return null;

      // Chrome can already be on a later tab when it delivers an activation. A different
      // background window's activation, however, must not interrupt the focused tab.
      if (expected?.windowId === win.id && expected.tabId !== tab.id) return null;
      const site = normalizeSiteFromUrl(tab.url);
      if (!site) return null;
      // Use the page origin only. Never follow or persist tab.favIconUrl itself.
      const iconOrigin = tab.favIconUrl && tab.url ? new URL(tab.url).origin + "/" : undefined;
      return { ...site, incognito: false, windowId: win.id, tabId: tab.id, iconOrigin };
    } catch {
      // A window may disappear between queries. Do not fall back to another tab.
      return null;
    }
  }

  private async observe(at: number, mode: Transition, iconTabId?: number,
    snapshot?: Promise<LiveSite | null>): Promise<ActivityContext | null> {
    const settings = this.getEffectiveSettings();
    const context = settings.paused ? null : await (snapshot ?? this.getCurrentContext());
    const eligible = context &&
      !domainMatchesIgnored(context.host ?? context.domain, settings.ignoredDomains);
    const refresh = context && (context.tabId === iconTabId || context.tabId !== this.activeSession?.tabId);
    await this.transition(eligible ? context : null, at, mode);
    if (eligible && context.iconOrigin) void rememberFavicon(context.domain, context.iconOrigin, !!refresh);
    return context;
  }

  private async transition(context: ActivityContext | null, at: number, mode: Transition): Promise<void> {
    const current = this.activeSession;
    if (!current && !context) return;
    if (!Number.isSafeInteger(at) || at < 0) throw new RangeError("Invalid observation timestamp");

    // Never start or emit a segment behind the latest committed or confirmed boundary after a clock rollback.
    if (at < this.watermark || (current !== null && at < current.lastObservedAt)) {
      if (!current) return;
      let segment: SiteSegment | undefined;
      const end = current.lastObservedAt;
      if (current.startedAt >= this.watermark && end - current.startedAt >= MIN_SEGMENT_DURATION_MS) {
        segment = {
          id: crypto.randomUUID(), domain: current.domain, incognito: false,
          startedAt: current.startedAt, endedAt: end,
          schemaVersion: DATA_SCHEMA_VERSION, createdAt: Math.max(at, end),
        };
      }
      await this.database.putRuntime(null, segment);
      this.activeSession = null;
      if (segment) this.watermark = Math.max(this.watermark, segment.endedAt);
      return;
    }

    const continuous = current && at >= current.lastObservedAt &&
      at - current.lastObservedAt <= MAX_OBSERVATION_GAP_MS;
    const masked = mode === "wake" && current?.windowId === -1 && current.tabId === -1;
    const resume = continuous && context && current.domain === context.domain &&
      (masked || (current.windowId === context.windowId && current.tabId === context.tabId)) &&
      (mode === "observe" || mode === "wake");

    // onStartup can arrive immediately after initialization. A worker wake on its
    // own must not advance the persisted cutoff across a browser restart.
    if (resume && mode === "wake") {
      this.activeSession = sessionFrom(context, current.startedAt, current.lastObservedAt);
      return;
    }
    if (resume && at === current.lastObservedAt) return;

    let segment: SiteSegment | undefined;
    if (current && !resume) {
      const end = continuous && mode !== "startup" && mode !== "wake"
        ? at : Math.min(at, current.lastObservedAt);
      if (current.startedAt >= this.watermark && end - current.startedAt >= MIN_SEGMENT_DURATION_MS) {
        segment = {
          id: crypto.randomUUID(), domain: current.domain, incognito: false,
          startedAt: current.startedAt, endedAt: end,
          schemaVersion: DATA_SCHEMA_VERSION, createdAt: Math.max(at, end),
        };
      }
    }

    const next = context ? sessionFrom(context, resume ? current.startedAt : at, at) : null;
    await this.database.putRuntime(next, segment);
    this.activeSession = next; // Keep in-memory state unchanged on transaction failure.
    if (segment) this.watermark = Math.max(this.watermark, segment.endedAt);
  }
}
