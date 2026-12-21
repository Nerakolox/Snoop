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
import {
  domainMatchesIgnored,
  normalizeDomainFromUrl,
  normalizeSiteFromUrl,
  sortAndNormalizeIgnoredDomains,
} from "./domain";

type TrackerStore = Pick<
  ExtensionDatabase,
  "getSettings" | "putSettings" | "getRuntime" | "putRuntime" | "latestSegmentEnd"
>;
type Transition = "observe" | "wake" | "startup" | "checkpoint";

const DEFAULT_SETTINGS: ExtensionSettings = {
  onboarded: false,
  paused: true,
  trackIncognito: false,
  ignoredDomains: [],
  retentionDays: null,
  timeZone: "local",
};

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
  private activeSession: ActiveSession | null = null;
  private watermark = 0;
  private initialized = false;

  public constructor(
    private readonly database: TrackerStore,
    private readonly now: () => number = Date.now,
  ) {}

  public async initialize(): Promise<void> {
    if (this.initialized) return;
    const stored = await this.database.getSettings(DEFAULT_SETTINGS);
    this.settings = normalizeSettings(stored);
    if (stored.trackIncognito || !stored.timeZone) await this.database.putSettings(this.settings);
    this.watermark = await this.database.latestSegmentEnd();

    const saved = (await this.database.getRuntime())?.activeSession;
    if (saved && (this.settings.paused || !canRestore(saved) || saved.startedAt < this.watermark)) {
      // Never revive a session without permission or turn private tabs into history.
      await this.database.putRuntime(null);
    } else if (saved) {
      this.activeSession = saved;
    }
    await this.observe(this.now(), "wake");
    this.initialized = true;
  }

  /** Refresh the committed high-water mark after history deletions or imports. */
  public async syncWatermark(): Promise<void> {
    this.watermark = await this.database.latestSegmentEnd();
  }

  public getSettings(): ExtensionSettings {
    return { ...this.settings, ignoredDomains: [...this.settings.ignoredDomains] };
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

  public async reconcile(observedAt = this.now(), iconTabId?: number): Promise<void> {
    await this.observe(observedAt, "observe", iconTabId);
  }

  public async recoverFromBrowserStartup(): Promise<void> {
    await this.observe(this.now(), "startup");
  }

  /** Split before deletion, retention or import so history cannot be written back later. */
  public async checkpoint(now: number): Promise<void> {
    if (this.activeSession) await this.observe(now, "checkpoint");
  }

  /** A focus-loss event is authoritative, even if Chrome already reports a new window. */
  public async stop(now: number): Promise<void> {
    await this.transition(null, now, "observe");
  }

  /** Window blur stops tracking unless our toolbar popup took focus (e.g. on macOS). */
  public async onWindowFocusLost(now = this.now()): Promise<void> {
    if (!this.settings.paused && (await this.getPopupContexts()).length > 0) {
      await this.reconcile(now);
      return;
    }
    await this.stop(now);
  }

  public async setPaused(paused: boolean): Promise<ExtensionSettings> {
    return this.replaceSettings({ paused, onboarded: true });
  }

  public async setIgnoredDomains(ignoredDomains: string[]): Promise<ExtensionSettings> {
    return this.replaceSettings({ ignoredDomains });
  }

  public async replaceSettings(next: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    const at = this.now();
    const settings = normalizeSettings(next, this.settings);
    await this.database.putSettings(settings);
    this.settings = settings;
    await this.reconcile(at);
    return this.getSettings();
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

  private async getCurrentContext(): Promise<(ActivityContext & { iconOrigin?: string }) | null> {
    try {
      // `idle` can just mean reading. Only the locked state excludes a focused page.
      if (await chrome.idle.queryState(60) === "locked") return null;
      const win = await chrome.windows.getLastFocused({ populate: false });
      if (win.id === undefined || win.id < 0 || win.incognito || win.state === "minimized") return null;
      if (!win.focused) {
        // On macOS our toolbar popup takes focus from its parent window. Chrome
        // reports windowId -1 for that popup, but the parent remains last-focused.
        const popups = await this.getPopupContexts();
        if (!popups.some(popup => popup.windowId === win.id || popup.windowId === -1)) return null;
      }
      const tabs = await chrome.tabs.query({ active: true, windowId: win.id });
      const tab = tabs[0];
      if (tabs.length !== 1 || tab.windowId !== win.id || tab.id === undefined || tab.id < 0 ||
          tab.active === false || tab.incognito !== false || tab.pendingUrl) return null;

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

  private async observe(at: number, mode: Transition, iconTabId?: number): Promise<ActivityContext | null> {
    const context = this.settings.paused ? null : await this.getCurrentContext();
    const eligible = context &&
      !domainMatchesIgnored(context.host ?? context.domain, this.settings.ignoredDomains);
    const refresh = context && (context.tabId === iconTabId || context.tabId !== this.activeSession?.tabId);
    await this.transition(eligible ? context : null, at, mode);
    if (eligible && context.iconOrigin) void rememberFavicon(context.domain, context.iconOrigin, !!refresh);
    return context;
  }

  private async transition(context: ActivityContext | null, at: number, mode: Transition): Promise<void> {
    const current = this.activeSession;
    if (!current && !context) return;
    if (!Number.isSafeInteger(at) || at < 0) throw new RangeError("Invalid observation timestamp");

    // Never start or emit a segment behind the latest committed boundary after a clock rollback.
    if (at < this.watermark) {
      if (!current) return;
      let segment: SiteSegment | undefined;
      const end = current.lastObservedAt;
      if (current.startedAt >= this.watermark && end - current.startedAt >= MIN_SEGMENT_DURATION_MS) {
        segment = {
          id: crypto.randomUUID(), domain: current.domain, incognito: false,
          startedAt: current.startedAt, endedAt: end,
          schemaVersion: DATA_SCHEMA_VERSION, createdAt: Math.max(this.now(), end),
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
          schemaVersion: DATA_SCHEMA_VERSION, createdAt: Math.max(this.now(), end),
        };
      }
    }

    const next = context ? sessionFrom(context, resume ? current.startedAt : at, at) : null;
    await this.database.putRuntime(next, segment);
    this.activeSession = next; // Keep in-memory state unchanged on transaction failure.
    if (segment) this.watermark = Math.max(this.watermark, segment.endedAt);
  }
}
