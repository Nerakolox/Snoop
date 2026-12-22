import type { ExtensionDatabase } from '../core/database';
import type { ActivityTracker } from '../core/tracker';
import { assertRange, hasFields } from '../data-management/normalization';
import type { SyncMessage, SyncPhase, SyncStatus } from './api';
import { hostName, problemCode, problemLabel, protocolVersion, readRules, sameRules, sequence, validId } from './protocol';
import type { DesktopRules, HistoryPreview, SyncBinding } from './storage';

export const RETRY_ALARM = 'snoop-desktop-retry';
type Run = (task: (at: number) => Promise<void>) => Promise<void>;
type Request = 'hello' | 'pair' | 'pairStatus' | 'resume' | 'rulesAck' | 'activity' | 'batch' | 'getRules';
type Pending = { binding: SyncBinding; rules: DesktopRules };
type Reply = Record<string, unknown>;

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
  private revision = 0;
  private dirty = false;
  private lastSent = 0;
  private lastActivity = '';
  private batchEnd = 0;
  private batchStart = 0;

  constructor(private readonly db: ExtensionDatabase, private readonly tracker: ActivityTracker,
    private readonly run: Run) {}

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
    this.connectionId = this.desktopId = this.lastActivity = '';
    this.dirty = false;
    this.lastSent = this.revision = 0;
  }

  private fail(code: unknown, retry: boolean) {
    this.close();
    this.problem = problemLabel(code);
    this.phase = retry ? 'offline' : 'attention';
    if (retry && this.binding) {
      const delay = 30 * 2 ** Math.min(4, this.retryCount++);
      void chrome.alarms.create(RETRY_ALARM, { when: Date.now() + Math.min(300_000, delay * (1000 + Math.random() * 100)) });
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
    if (this.port || this.binding || this.phase === 'connecting') this.fail('permission', false);
    void chrome.alarms.clear(RETRY_ALARM);
  }

  async wake() {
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
    else await this.connect(false);
  }

  async connect(manual: boolean) {
    if (this.port || (!manual && (this.phase === 'attention' || !this.binding))) return;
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
    try {
      const port = chrome.runtime.connectNative(hostName);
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
    try {
      this.port.postMessage({ type, ...base, ...bound, ...body });
      this.schedule(12_000, async () => this.fail('timeout', true));
    } catch { this.fail('desktop_offline', true); }
  }

  private async receive(message: unknown, at: number) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || !this.inFlight) invalid();
    const reply = message as Reply;
    const request = this.inFlight;
    this.inFlight = undefined;
    this.cancelTimer();
    if (reply.type === 'error') {
      if (request === 'batch' && reply.code === 'invalid_batch' && sequence(reply.seq) &&
          reply.seq >= this.batchStart && reply.seq <= this.batchEnd) this.failedSeq = reply.seq;
      this.fail(reply.code, reply.code === 'desktop_offline' || (reply.retryable === true && !this.failedSeq));
      return;
    }
    if (reply.protocolVersion !== protocolVersion) return this.fail('unsupported_protocol', false);
    const fields = (...keys: string[]) => hasFields(reply, ['type', 'protocolVersion', 'connectionId', ...keys]);
    if (request === 'hello') {
      if (reply.type !== 'welcome' || !fields('desktopId') || !validId(reply.desktopId) || !validId(reply.connectionId)) invalid();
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
    if (!this.port) return;
    if (!this.rules || !sameRules(this.rules, rules)) return this.activate(rules, at);
    if (request === 'batch' && reply.type === 'state' && !rules.paused) invalid();
    await this.pump(at);
  }

  private async activate(rules: DesktopRules, at: number) {
    await this.tracker.applyDesktopRules(this.binding!.streamId, rules, at);
    this.rules = rules;
    if (!this.port) return;
    await this.db.setConnectionFailure(this.binding!.streamId, null);
    if (!this.port) return;
    this.phase = 'connected';
    this.code = undefined;
    this.retryCount = 0;
    this.dirty = true;
    this.lastActivity = '';
    this.send('rulesAck', { rulesVersion: rules.rulesVersion });
  }

  // Coalesce focus changes during an in-flight request. Never queue a stale
  // activity payload or keep a copy of history after postMessage.
  async observed(at: number) {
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
      const key = JSON.stringify(activity);
      if (key !== this.lastActivity || at - this.lastSent >= 25_000 || at < this.lastSent) {
        this.lastActivity = key;
        this.lastSent = at;
        this.send('activity', { activity, observedAt: at, revision: ++this.revision, rulesVersion });
        return;
      }
    }
    if (!paused) {
      const items = await this.db.prepareSyncBatch(at);
      if (items.length) {
        this.batchStart = items[0].seq;
        this.batchEnd = items[items.length - 1].seq;
        this.send('batch', { items, rulesVersion });
        return;
      }
    }
    // Repeated popup reads must not keep pushing the rules poll into the future.
    if (this.port && !this.timer) this.schedule(5000, async () => this.send('getRules'));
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
    await chrome.alarms.clear(RETRY_ALARM);
    if (!reset) await this.tracker.disconnectSync(at);
    this.phase = 'off';
    this.rules = this.binding = this.problem = this.failedSeq = undefined;
    this.prompt = '';
  }

  async handle(message: SyncMessage, at: number): Promise<SyncStatus | HistoryPreview> {
    switch (message.type) {
      case 'sync_status': return this.status();
      case 'sync_connect': await this.connect(true); break;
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
        await this.connect(true);
        break;
    }
    return this.status();
  }
}
