import type { ExtensionDatabase } from '../core/database';
import { domainMatchesIgnored } from '../core/domain';
import { readFaviconBase64 } from '../core/favicon';
import type { ActivityTracker } from '../core/tracker';
import { assertRange, hasFields } from '../data-management/normalization';
import type { SyncMessage, SyncPhase, SyncStatus } from './api';
import { hostName, problemCode, problemLabel, protocolVersion, readRules, sameRules, sequence, validId } from './protocol';
import type { DesktopRules, HistoryPreview, PendingConnectReload, SyncBinding } from './storage';

export const RETRY_ALARM = 'snoop-desktop-retry';
const PENDING_RELOAD_MAX_AGE_MS = 30_000;
const REQUEST_TIMEOUT_MS = 25_000;
const IDLE_POLL_MS = 15_000;
const SLEEP_SUSPEND_THRESHOLD_MS = 60_000;
const OFFLINE_RECONNECT_COOLDOWN_MS = 10_000;
const SOURCE_BUSY_FIRST_RETRY_MS = 2_000;
const RETRY_DELAYS_MS = [10_000, 20_000, 40_000, 60_000, 120_000] as const;
const MAX_ICONS_PER_REQUEST = 4;
const MAX_ICONS_PAYLOAD_BYTES = 180 * 1024;
const MAX_RECENT_ICON_DOMAINS = 200;
type Run = (task: (at: number) => Promise<void>) => Promise<void>;
type Request = 'hello' | 'pair' | 'pairStatus' | 'resume' | 'rulesAck' | 'activity' | 'batch' | 'icons' | 'getRules';
type Pending = { binding: SyncBinding; rules: DesktopRules };
type Reply = Record<string, unknown>;
export type ConnectTabContext = Pick<PendingConnectReload, 'windowId' | 'index'>;
export interface ConnectOptions {
  at?: number;
  tab?: ConnectTabContext;
  allowReload?: boolean;
}

function invalid(): never { throw new Error('无效的桌面端响应'); }

// All entry points and Port callbacks run on the same queue as the tracker.
// Only postMessage runs inside a task. The queue never waits for a reply.
export class DesktopConnector {
  private phase: SyncPhase = 'off';
  private port?: chrome.runtime.Port;
  private inFlight?: Request;
  private timer?: ReturnType<typeof setTimeout>;
  private desktopId = '';
  private connectionId = '';
  private binding?: SyncBinding;
  private pending?: Pending;
  private code?: string;
  private problem?: string;
  private failedSeq?: number;
  private prompt = '';
  private rules?: DesktopRules;
  private retryCount = 0;
  private permissionEpoch = 0;
  private reloadAttempted = false;
  private revision = 0;
  private dirty = false;
  private lastSent = 0;
  private lastActivity = '';
  private activityDomain = '';
  private lastAttemptAt = -Infinity;
  private batchEnd = 0;
  private batchStart = 0;
  private batchImported = false;
  private importedAtSupported = true;
  private sentIcons = new Set<string>();
  private pendingIcons = new Set<string>();
  private inFlightIcons: string[] = [];
  private iconsSupported = true;
  private lastIconDesktopId = '';

  constructor(private readonly db: ExtensionDatabase, private readonly tracker: ActivityTracker,
    private readonly run: Run, private readonly now: () => number = Date.now) {}

  private cancelTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(ms: number, task: (at: number) => Promise<void>) {
    this.cancelTimer();
    const port = this.port;
    const timer = setTimeout(() => this.callback(port, async at => {
      if (timer !== this.timer) return;
      this.timer = undefined;
      await task(at);
    }), ms);
    this.timer = timer;
  }

  private callback(port: chrome.runtime.Port | undefined, task: (at: number) => Promise<void>) {
    void this.run(async at => {
      if (!port || port !== this.port) return;
      try { await task(at); }
      catch { if (port === this.port) this.fail('invalid_message', false); }
    }).catch(() => { if (port && port === this.port) this.fail('storage_unavailable', false); });
  }

  private close(notify = false) {
    this.cancelTimer();
    const port = this.port;
    this.port = undefined;
    const streamId = this.pending?.binding.streamId ?? this.binding?.streamId;
    if (notify && port && streamId && this.connectionId) {
      try { port.postMessage({ type: 'disconnect', protocolVersion, connectionId: this.connectionId, streamId }); }
      catch { /* Local revocation must also work offline. */ }
    }
    port?.disconnect();
    this.inFlight = this.code = this.pending = undefined;
    this.connectionId = this.desktopId = this.lastActivity = this.activityDomain = '';
    this.dirty = false;
    this.lastSent = this.revision = 0;
    this.inFlightIcons = [];
    this.iconsSupported = this.importedAtSupported = true;
  }

  private fail(code: unknown, retry: boolean) {
    this.close();
    this.problem = problemLabel(code);
    this.phase = retry ? 'offline' : 'attention';
    if (retry && this.binding) {
      const attempt = this.retryCount++;
      const baseDelay = code === 'source_busy' && attempt === 0
        ? SOURCE_BUSY_FIRST_RETRY_MS
        : RETRY_DELAYS_MS[Math.min(
            RETRY_DELAYS_MS.length - 1,
            code === 'source_busy' ? Math.max(0, attempt - 1) : attempt,
          )];
      const delayMs = Math.min(120_000, Math.round(baseDelay * (1 + Math.random() * 0.1)));
      void chrome.alarms.create(RETRY_ALARM, { when: this.now() + delayMs });
    }
    if (this.binding) {
      // Persist only known codes, never a raw Host response. A sleeping MV3
      // worker must not relaunch an incompatible Host on every heartbeat.
      void this.db.setConnectionFailure(this.binding.streamId, {
        code: problemCode(code), retryCount: retry ? this.retryCount : 0, failedSeq: this.failedSeq,
      }).catch(() => { /* Keep the in-memory failure even when storage is unavailable. */ });
    }
  }

  permissionRemoved() {
    this.permissionEpoch++;
    this.reloadAttempted = false;
    if (this.port || this.binding || this.phase === 'connecting') this.fail('permission', false);
    void chrome.alarms.clear(RETRY_ALARM);
    void this.db.setPendingConnectReload(null).catch(() => {});
  }

  private async reopenSettingsTab(marker: PendingConnectReload) {
    if (typeof chrome.tabs?.create !== 'function' || typeof chrome.runtime?.getURL !== 'function') return;
    const url = chrome.runtime.getURL('dashboard.html#settings');
    try {
      if (typeof chrome.tabs.query === 'function') {
        const base = chrome.runtime.getURL('dashboard.html');
        const target = new URL(url);
        const existing = await chrome.tabs.query({ url: `${base}*` });
        if (existing.some(tab => {
          const candidate = tab.url || tab.pendingUrl;
          if (!candidate) return false;
          try {
            const parsed = new URL(candidate);
            return parsed.origin === target.origin && parsed.pathname === target.pathname && parsed.hash === target.hash;
          } catch {
            return false;
          }
        })) return;
      }
    } catch { /* Best-effort duplicate check; proceed to create. */ }
    const fallback: chrome.tabs.CreateProperties = { url, active: true };
    if (typeof marker.windowId === 'number' || typeof marker.index === 'number') {
      try {
        await chrome.tabs.create({
          ...fallback,
          ...(typeof marker.windowId === 'number' ? { windowId: marker.windowId } : {}),
          ...(typeof marker.index === 'number' ? { index: marker.index } : {}),
        });
        return;
      } catch { /* Saved window or index may no longer exist; fall back below. */ }
    }
    try {
      await chrome.tabs.create(fallback);
    } catch { /* Reopening the settings tab is best-effort. */ }
  }

  async wake(at = this.now()) {
    const reloadMarker = await this.db.takePendingConnectReload();
    if (reloadMarker) {
      const fresh = typeof reloadMarker.at === 'number' && Number.isFinite(reloadMarker.at) &&
        at >= reloadMarker.at && at - reloadMarker.at <= PENDING_RELOAD_MAX_AGE_MS;
      const epoch = this.permissionEpoch;
      if (fresh && !this.port && await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) {
        if (epoch !== this.permissionEpoch) return;
        await this.reopenSettingsTab(reloadMarker);
        if (epoch !== this.permissionEpoch) return;
        await this.connect(true, { at, allowReload: false });
        return;
      }
    }
    const state = await this.db.getSyncState();
    if (!state.binding || this.port) return;
    this.binding = state.binding;
    this.rules = state.rules ?? undefined;
    if (state.failure) {
      this.problem = problemLabel(state.failure.code);
      this.retryCount = state.failure.retryCount;
      if (!this.retryCount) {
        this.phase = 'attention';
        this.failedSeq = state.failure.failedSeq;
        this.prompt = crypto.randomUUID();
        return;
      }
    }
    if (await chrome.alarms.get(RETRY_ALARM)) this.phase = 'offline';
    else await this.connect(false, { at });
  }

  async connect(manual: boolean, options?: ConnectOptions) {
    if (this.port || (!manual && (this.phase === 'attention' || !this.binding))) return;
    const at = options?.at ?? this.now();
    this.lastAttemptAt = at;
    const allowReload = options?.allowReload ?? manual;
    const epoch = this.permissionEpoch;
    this.phase = 'connecting';
    if (!await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) {
      this.permissionRemoved();
      return;
    }
    if (manual) {
      const state = await this.db.getSyncState();
      this.binding = state.binding ?? undefined;
      this.rules = state.rules ?? undefined;
      this.retryCount = 0;
      await chrome.alarms.clear(RETRY_ALARM);
    }
    if (epoch !== this.permissionEpoch) return;
    this.problem = this.failedSeq = undefined;
    this.prompt = crypto.randomUUID();
    // Chromium does not attach connectNative to an already-running MV3 Service
    // Worker after optional nativeMessaging is granted. Reload once to expose it.
    if (typeof chrome.runtime.connectNative !== 'function') {
      if (allowReload && !this.reloadAttempted && typeof chrome.runtime.reload === 'function') {
        try {
          await this.db.setPendingConnectReload({ at, windowId: options?.tab?.windowId, index: options?.tab?.index });
        } catch {
          this.fail('storage_unavailable', false);
          return;
        }
        if (epoch !== this.permissionEpoch) {
          await this.db.setPendingConnectReload(null).catch(() => {});
          return;
        }
        this.reloadAttempted = true;
        try {
          chrome.runtime.reload();
        } catch {
          await this.db.setPendingConnectReload(null).catch(() => {});
          this.fail('native_api_unavailable', false);
        }
        return;
      }
      this.fail('native_api_unavailable', false);
      return;
    }
    try {
      const port = chrome.runtime.connectNative(hostName);
      this.reloadAttempted = false;
      this.port = port;
      port.onMessage.addListener(message => this.callback(port, at => this.receive(message, at)));
      port.onDisconnect.addListener(() => {
        // Read lastError in this callback, never forward OS strings or paths to the UI.
        const missing = /not found|forbidden|not allowed|not registered/i.test(chrome.runtime.lastError?.message ?? '');
        this.callback(port, async () => this.fail(missing ? 'missing_host' : 'desktop_offline', !missing));
      });
      this.send('hello', { supportedProtocolVersions: [protocolVersion] });
    } catch { this.fail('missing_host', false); }
  }

  private send(type: Request, body: Reply = {}) {
    // Permission can be withdrawn synchronously during any IndexedDB await.
    if (!this.port) return;
    if (this.inFlight) invalid();
    const base = type === 'hello' ? {} : { protocolVersion, connectionId: this.connectionId };
    const bound = this.phase === 'connected' ? { streamId: this.binding!.streamId } : {};
    this.inFlight = type;
    const sentAt = this.now();
    try {
      this.port.postMessage({ type, ...base, ...bound, ...body });
      this.schedule(REQUEST_TIMEOUT_MS, async at => {
        if (this.now() - sentAt > SLEEP_SUSPEND_THRESHOLD_MS) {
          this.retryCount = 0;
          this.close();
          if (this.binding) {
            this.phase = 'offline';
            await this.connect(false, { at });
          } else {
            this.problem = problemLabel('timeout');
            this.phase = 'offline';
          }
          return;
        }
        this.fail('timeout', true);
      });
    } catch { this.fail('desktop_offline', true); }
  }

  private async receive(message: unknown, at: number) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || !this.inFlight) invalid();
    const reply = message as Reply;
    const request = this.inFlight;
    this.inFlight = undefined;
    this.cancelTimer();
    if (reply.type === 'error') {
      if (request === 'icons' && reply.code === 'invalid_message') {
        this.iconsSupported = false;
        this.pendingIcons.clear();
        this.inFlightIcons = [];
        if (this.port) await this.pump(at);
        return;
      }
      if (request === 'batch' && reply.code === 'invalid_batch' && this.batchImported) {
        // An older desktop rejects the import marker. Send the same records without it.
        this.importedAtSupported = false;
        if (this.port) await this.pump(at);
        return;
      }
      if (request === 'batch' && reply.code === 'invalid_batch' && sequence(reply.seq) &&
          reply.seq >= this.batchStart && reply.seq <= this.batchEnd) this.failedSeq = reply.seq;
      this.fail(reply.code, reply.code === 'desktop_offline' || (reply.retryable === true && !this.failedSeq));
      return;
    }
    if (reply.protocolVersion !== protocolVersion) return this.fail('unsupported_protocol', false);
    const fields = (...keys: string[]) => hasFields(reply, ['type', 'protocolVersion', 'connectionId', ...keys]);
    if (request === 'hello') {
      if (reply.type !== 'welcome' || !fields('desktopId') || !validId(reply.desktopId) || !validId(reply.connectionId)) invalid();
      if (this.lastIconDesktopId && this.lastIconDesktopId !== reply.desktopId) {
        this.sentIcons.clear();
        this.pendingIcons.clear();
      }
      this.lastIconDesktopId = reply.desktopId;
      this.desktopId = reply.desktopId;
      this.connectionId = reply.connectionId;
      const { installationId, profileInstanceId } = await this.db.getSyncState();
      if (!this.port) return;
      const identities = { installationId, profileInstanceId };
      if (this.binding) {
        const { desktopId, sourceId, streamId, token } = this.binding;
        if (desktopId !== this.desktopId) return this.fail('invalid_binding', false);
        this.send('resume', { ...identities, sourceId, streamId, token });
      } else this.send('pair', identities);
      return;
    }
    if (reply.connectionId !== this.connectionId) invalid();
    if (request === 'pair' || request === 'pairStatus' || request === 'resume') {
      if (request !== 'resume' && reply.type === 'pending') {
        if (!fields('code') || typeof reply.code !== 'string' || !/^\d{6}$/.test(reply.code) ||
            (this.code && this.code !== reply.code)) invalid();
        this.phase = 'pairing';
        this.code = reply.code;
        this.schedule(1000, async () => this.send('pairStatus'));
        return;
      }
      if (reply.type !== 'ready' || !fields('streamId', 'sourceId', 'ackedThrough', 'rules', ...(request === 'resume' ? [] : ['token'])) ||
          !validId(reply.streamId) || !validId(reply.sourceId) ||
          !sequence(reply.ackedThrough)) invalid();
      const rules = readRules(reply.rules);
      if (request === 'resume') {
        if (reply.streamId !== this.binding?.streamId || reply.sourceId !== this.binding?.sourceId) invalid();
        try { await this.db.recoverSync(reply.streamId, reply.ackedThrough, at); }
        catch { return this.fail('expected_seq', false); }
        await this.activate(rules, at);
      } else {
        if (!this.code || !validId(reply.token, 64) || reply.ackedThrough !== 0) invalid();
        const { installationId, profileInstanceId } = await this.db.getSyncState();
        if (!this.port) return;
        const binding = { installationId, profileInstanceId, desktopId: this.desktopId,
          streamId: reply.streamId, sourceId: reply.sourceId, token: reply.token };
        this.pending = { binding, rules };
        this.phase = 'consent';
        this.schedule(5 * 60_000, async () => { this.close(true); this.fail('pair_expired', false); });
      }
      return;
    }
    if (this.phase !== 'connected' || reply.streamId !== this.binding?.streamId) invalid();
    const rules = readRules(reply.rules);
    if (reply.type === 'ack' && request === 'batch' && fields('streamId', 'ackedThrough', 'rules')) {
      if (reply.ackedThrough !== this.batchEnd) return this.fail('expected_seq', false);
      await this.db.ackSync(this.binding!.streamId, this.batchEnd, at);
    } else if (reply.type !== 'state' || !fields('streamId', 'rules')) invalid();
    if (request === 'icons') {
      for (const domain of this.inFlightIcons) this.sentIcons.add(domain);
      this.inFlightIcons = [];
    }
    if (!this.port) return;
    if (!this.rules || !sameRules(this.rules, rules)) return this.activate(rules, at);
    if (request === 'batch' && reply.type === 'state' && !rules.paused) invalid();
    await this.pump(at);
  }

  private enqueueIcon(domain: string) {
    if (!domain || !this.iconsSupported || this.sentIcons.has(domain)) return;
    if (domainMatchesIgnored(domain, this.tracker.getEffectiveSettings().ignoredDomains)) return;
    this.pendingIcons.add(domain);
  }

  async iconUpdated(domain: string, at = this.now()) {
    if (!domain) return;
    this.sentIcons.delete(domain);
    this.inFlightIcons = this.inFlightIcons.filter(item => item !== domain);
    if (this.phase !== 'connected' || !this.iconsSupported) return;
    this.enqueueIcon(domain);
    try { await this.pump(at); }
    catch { /* Best-effort icon sync. */ }
  }

  private async activate(rules: DesktopRules, at: number) {
    await this.tracker.applyDesktopRules(this.binding!.streamId, rules, at);
    this.rules = rules;
    if (!this.port) return;
    await this.db.setConnectionFailure(this.binding!.streamId, null);
    if (!this.port) return;
    await chrome.alarms.clear(RETRY_ALARM);
    if (!this.port) return;
    this.phase = 'connected';
    this.code = undefined;
    this.retryCount = 0;
    this.dirty = true;
    this.lastActivity = '';
    if (!rules.paused && this.iconsSupported) {
      try {
        const synced = await this.db.listSyncedDomains(MAX_RECENT_ICON_DOMAINS);
        if (!this.port) return;
        for (const domain of synced) this.enqueueIcon(domain);
      } catch { /* Best-effort favicon pre-queue; never block sync activation. */ }
    }
    this.send('rulesAck', { rulesVersion: rules.rulesVersion });
  }

  // Coalesce focus changes during an in-flight request. Never queue a stale
  // activity payload or keep a copy of history after postMessage.
  async observed(at: number, allowReconnect = true) {
    if (allowReconnect && this.phase === 'offline' && this.binding && !this.port &&
        (at - this.lastAttemptAt >= OFFLINE_RECONNECT_COOLDOWN_MS || at < this.lastAttemptAt)) {
      try { await this.connect(false, { at }); }
      catch { /* Keep offline state; retry alarm remains active. */ }
      return;
    }
    if (this.phase !== 'connected') return;
    this.dirty = true;
    try { await this.pump(at); }
    catch { this.fail('storage_unavailable', false); }
  }

  private async pump(at: number) {
    if (this.inFlight || this.phase !== 'connected' || !this.rules) return;
    const rulesVersion = this.rules.rulesVersion;
    const paused = this.tracker.getEffectiveSettings().paused;
    if (this.dirty) {
      this.dirty = false;
      const activity = paused ? null : await this.db.getSyncActivity(this.tracker.getActiveSession(), at);
      if (activity?.domain) this.enqueueIcon(activity.domain);
      const key = JSON.stringify(activity);
      if (key !== this.lastActivity || at - this.lastSent >= 25_000 || at < this.lastSent) {
        this.lastActivity = key;
        this.activityDomain = activity?.domain ?? '';
        this.lastSent = at;
        this.send('activity', { activity, observedAt: at, revision: ++this.revision, rulesVersion });
        return;
      }
    }
    if (!paused) {
      const items = await this.db.prepareSyncBatch(at);
      if (items.length) {
        for (const item of items) {
          if (item.kind === 'fact') this.enqueueIcon(item.domain);
        }
        this.batchStart = items[0].seq;
        this.batchEnd = items[items.length - 1].seq;
        this.batchImported = this.importedAtSupported && items.some(item => item.kind === 'fact' && item.importedAt !== undefined);
        this.send('batch', { rulesVersion, items: this.importedAtSupported ? items
          : items.map(item => item.kind === 'fact' ? { ...item, importedAt: undefined } : item) });
        return;
      }
      if (this.iconsSupported && this.pendingIcons.size > 0) {
        const ignored = this.tracker.getEffectiveSettings().ignoredDomains;
        const icons: { domain: string; pngBase64: string }[] = [];
        let payloadBytes = 0;
        while (this.pendingIcons.size > 0 && icons.length < MAX_ICONS_PER_REQUEST) {
          const next = this.pendingIcons.values().next().value as string;
          this.pendingIcons.delete(next);
          if (this.sentIcons.has(next) || domainMatchesIgnored(next, ignored)) continue;
          // Being queued is not permission. The desktop must already know this domain,
          // and a deletion or a rejected record may have changed that since.
          if (next !== this.activityDomain && !await this.db.isSyncedDomain(next)) continue;
          const pngBase64 = await readFaviconBase64(next);
          if (!this.port || this.phase !== 'connected' || this.inFlight) return;
          if (!pngBase64) {
            this.sentIcons.add(next);
            continue;
          }
          const itemBytes = next.length + pngBase64.length + 40;
          if (icons.length > 0 && payloadBytes + itemBytes > MAX_ICONS_PAYLOAD_BYTES) {
            this.pendingIcons.add(next);
            break;
          }
          payloadBytes += itemBytes;
          icons.push({ domain: next, pngBase64 });
        }
        if (icons.length > 0) {
          this.inFlightIcons = icons.map(item => item.domain);
          this.send('icons', { icons });
          return;
        }
      }
    }
    // Repeated popup reads must not keep pushing the rules poll into the future.
    if (this.port && !this.timer) this.schedule(IDLE_POLL_MS, async () => this.send('getRules'));
  }

  async status(): Promise<SyncStatus> {
    const state = await this.db.getSyncState();
    const rules = state.rules ?? this.pending?.rules;
    return {
      phase: this.phase, bound: !!state.binding, pending: state.pendingCount, lastAckAt: state.lastAckAt,
      localPaused: this.tracker.getSettings().paused,
      paused: rules?.paused ?? false, ignoredDomains: rules?.ignoredDomains ?? [],
      code: this.code, failedSeq: this.failedSeq, prompt: this.prompt,
      problem: state.interruptedReason === 'queue' ? '同步队列不完整，请断开连接后重新配对。'
        : this.problem ?? (state.interrupted ? '同步存储中断，请重新选择补传范围。' : undefined),
    };
  }

  summary() {
    return this.phase === 'off' ? undefined : {
      phase: this.phase, paused: !!this.rules?.paused, ignoredDomains: this.rules?.ignoredDomains ?? [],
    };
  }

  async maintain<T>(operation: () => Promise<T>, reset = false, at = Date.now()): Promise<T> {
    // A batch already written to a Port may have committed. Fence off its late
    // reply and read the receiver's cursor before sending any surviving tails.
    const fenced = this.inFlight === 'batch';
    if (fenced) this.close(reset);
    try {
      const result = await operation();
      if (reset) await this.disconnect(at, true);
      else if (fenced) await this.connect(false);
      return result;
    } catch (error) {
      if (fenced || reset) this.fail('storage_unavailable', false);
      throw error;
    }
  }

  async disconnect(at: number, reset = false) {
    this.close(true);
    this.reloadAttempted = false;
    await chrome.alarms.clear(RETRY_ALARM);
    if (!reset) await this.tracker.disconnectSync(at);
    else await this.db.setPendingConnectReload(null).catch(() => {});
    this.phase = 'off';
    this.rules = this.binding = this.problem = this.failedSeq = undefined;
    this.prompt = '';
    this.sentIcons.clear();
    this.pendingIcons.clear();
    this.inFlightIcons = [];
    this.lastIconDesktopId = '';
    this.lastAttemptAt = -Infinity;
  }

  async handle(message: SyncMessage, at: number, senderTab?: ConnectTabContext): Promise<SyncStatus | HistoryPreview> {
    switch (message.type) {
      case 'sync_status': return this.status();
      case 'sync_connect': await this.connect(true, { at, tab: senderTab }); break;
      case 'sync_disconnect': await this.disconnect(at); break;
      case 'sync_preview':
      case 'sync_authorize':
      case 'sync_history': {
        if (!message.prompt || message.prompt !== this.prompt ||
            (this.phase !== 'connected' && this.phase !== 'consent')) throw new Error('连接已变化，请重新确认。');
        const selection = message.selection;
        if (selection !== 'future' && selection !== 'all') assertRange(selection);
        if (message.type === 'sync_preview') return this.db.previewHistory(selection, at, this.pending?.rules);
        if (message.type === 'sync_authorize') {
          if (!this.pending || this.phase !== 'consent') throw new Error('请先确认配对。');
          const { binding, rules } = this.pending;
          await this.db.authorizeSync(binding, selection, at, rules);
          this.binding = binding;
          this.pending = undefined;
          this.sentIcons.clear();
          this.pendingIcons.clear();
          this.inFlightIcons = [];
          try { await this.activate(rules, at); }
          catch { this.fail('storage_unavailable', false); }
        } else {
          if (this.phase !== 'connected' || selection === 'future') throw new Error('请先连接并选择历史范围。');
          await this.db.enqueueHistory(selection, at);
          await this.observed(at);
        }
        break;
      }
      case 'sync_skip':
        if (!this.binding || !this.failedSeq || message.prompt !== this.prompt ||
            message.seq !== this.failedSeq) throw new Error('待处理记录已变化。');
        await this.db.skipSyncItem(this.binding.streamId, message.seq);
        await this.connect(true, { at, tab: senderTab });
        break;
    }
    return this.status();
  }
}
