import { ExtensionDatabase } from '../core/database';
import { normalizeDomainInput } from '../core/domain';
import { refreshFavicons } from '../core/favicon';
import { History } from '../core/history';
import { ActivityTracker } from '../core/tracker';
import type { ExtensionMessage, MessageDataByType } from '../shared/messages';

const database = new ExtensionDatabase();
const tracker = new ActivityTracker(database);
const history = new History(database, tracker);

// Serialize tab events, UI writes and maintenance. A rejected operation must not
// block subsequent events, and every task binds its timestamp at enqueue time.
let tail = Promise.resolve();
function enqueue<T>(task: (at: number) => Promise<T>, at = Date.now()): Promise<T> {
  const result = tail.then(async () => {
    await tracker.initialize(at);
    return task(at);
  });
  tail = result.then(() => {}, () => {});
  return result;
}

function observe(expected?: chrome.tabs.OnActivatedInfo, iconTabId?: number) {
  const at = Date.now();
  void enqueue(tracker.prepareObservation(expected, iconTabId, at), at);
}

async function handle(message: ExtensionMessage, at: number): Promise<MessageDataByType[keyof MessageDataByType]> {
  switch (message.type) {
    case 'get_status': {
      const current = await tracker.getCurrentActivity(at);
      return { version: chrome.runtime.getManifest().version, now: at, settings: tracker.getSettings(), current };
    }
    case 'set_paused':
      if (typeof message.paused !== 'boolean') throw new Error('暂停状态无效');
      return tracker.setPaused(message.paused, at);
    case 'set_time_zone':
      if (message.timeZone !== 'local' && message.timeZone !== 'UTC') throw new Error('时区无效');
      return tracker.replaceSettings({ timeZone: message.timeZone }, at);
    case 'set_retention': {
      const days = message.days;
      if (days !== null && (!Number.isSafeInteger(days) || days <= 0 || days > 36500)) throw new Error('保留期限无效');
      const settings = await tracker.replaceSettings({ retentionDays: days }, at);
      await history.prune(at);
      return settings;
    }
    case 'ignore_domain':
    case 'remove_ignored_domain': {
      const rule = normalizeDomainInput(message.domain);
      if (!rule) throw new Error('请输入有效的网站域名');
      const list = tracker.getSettings().ignoredDomains;
      return tracker.setIgnoredDomains(
        message.type === 'ignore_domain' ? [...list, rule] : list.filter(x => x !== rule),
        at,
      );
    }
    case 'get_site_stats': return history.stats(message.range, at);
    case 'get_timeline': return history.timeline(message.range, message.domain, at);
    case 'export_data': return history.export(message.options, at);
    case 'import_data': return history.import(message.payload, at);
    case 'delete_data': return history.delete(message.options, at);
    default: throw new Error('未知操作');
  }
}

// Serialize just the snapshot, not hundreds of icon reads. Tabs keep tracking while
// the batch runs; simultaneous requests from different dashboards share one job.
let iconJob: Promise<MessageDataByType['refresh_favicons']> | undefined;
function refreshIcons() {
  return iconJob ??= enqueue(at => history.faviconDomains(at)).then(refreshFavicons)
    .finally(() => { iconJob = undefined; });
}

chrome.runtime.onMessage.addListener((message: ExtensionMessage, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  const task = message?.type === 'refresh_favicons' ? refreshIcons() : enqueue(at => handle(message, at));
  void task.then(
    data => respond({ ok: true, data }),
    error => respond({ ok: false, error: error instanceof Error ? error.message : '操作失败' }),
  );
  return true;
});

chrome.tabs.onActivated.addListener(info => observe(info));
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (!tab.active) return;
  const refresh = change.favIconUrl || change.status === 'complete';
  if (refresh || change.url !== undefined || change.status !== undefined) {
    observe({ windowId: tab.windowId, tabId: id }, refresh ? id : undefined);
  }
});
chrome.tabs.onAttached.addListener(() => observe());
chrome.tabs.onDetached.addListener(() => observe());
chrome.tabs.onReplaced.addListener(() => observe());
chrome.tabs.onRemoved.addListener(() => observe());
chrome.windows.onFocusChanged.addListener(id => {
  if (id === chrome.windows.WINDOW_ID_NONE) void enqueue(at => tracker.onWindowFocusLost(at));
  else observe();
});
chrome.windows.onBoundsChanged.addListener(() => observe());
chrome.windows.onRemoved.addListener(() => observe());
chrome.idle.onStateChanged.addListener(state => {
  if (state === 'locked') void enqueue(at => tracker.stop(at));
  else observe();
});

const HEARTBEAT = 'snoop-foreground';
const EXPIRY = 'snoop-retention';
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === HEARTBEAT) observe();
  if (name === EXPIRY) void enqueue(at => history.prune(at));
});
function start() {
  void enqueue(async at => {
    await tracker.recoverFromBrowserStartup(at);
    await history.prune(at);
  });
}
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);

// Check for missing alarms on every worker wake, without resetting existing ones.
async function ensureAlarm(name: string, periodInMinutes: number) {
  if (!await chrome.alarms.get(name)) await chrome.alarms.create(name, { periodInMinutes });
}
void ensureAlarm(HEARTBEAT, 0.5);
void ensureAlarm(EXPIRY, 60);
