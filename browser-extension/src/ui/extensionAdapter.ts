import type { DeleteOptions, ExportOptions, ExtensionMessage, MessageDataByType, MessageResponse } from '../shared/messages';
import type { StatsRange } from '../shared/types';
import type { HistorySelection } from '../sync/storage';

export interface ExtensionInfo {
  name: string;
  version: string;
  dev: boolean;
}

export function getExtensionInfo(): ExtensionInfo {
  const dev = import.meta.env?.MODE === 'development';
  try {
    const manifest = typeof chrome !== 'undefined' ? chrome.runtime?.getManifest?.() : undefined;
    return {
      name: manifest?.name || 'Snoop · 网站时长',
      version: manifest?.version_name || manifest?.version || '',
      dev,
    };
  } catch {
    return { name: 'Snoop · 网站时长', version: '', dev };
  }
}

async function request<M extends ExtensionMessage>(message: M): Promise<MessageDataByType[M['type']]> {
  const response: MessageResponse<MessageDataByType[M['type']]> = await chrome.runtime.sendMessage(message);
  if (!response) throw new Error('后台暂时不可用，请重新打开插件');
  if (!response.ok) throw new Error(response.error);
  return response.data;
}

export const api = {
  syncStatus: () => request({ type: 'sync_status' }),
  connect: () => request({ type: 'sync_connect' }),
  disconnect: () => request({ type: 'sync_disconnect' }),
  preview: (selection: HistorySelection, prompt: string) => request({ type: 'sync_preview', selection, prompt }),
  authorize: (selection: HistorySelection, prompt: string) => request({ type: 'sync_authorize', selection, prompt }),
  syncHistory: (selection: HistorySelection, prompt: string) => request({ type: 'sync_history', selection, prompt }),
  skipFailed: (seq: number, prompt: string) => request({ type: 'sync_skip', seq, prompt }),
  getStatus: () => request({ type: 'get_status' }),
  refreshFavicons: () => request({ type: 'refresh_favicons' }),
  getSiteStats: (range: StatsRange) => request({ type: 'get_site_stats', range }),
  getTimeline: (range: StatsRange, domain?: string) => request({ type: 'get_timeline', range, domain }),
  setPaused: (paused: boolean) => request({ type: 'set_paused', paused }),
  ignoreDomain: (domain: string) => request({ type: 'ignore_domain', domain }),
  removeIgnoredDomain: (domain: string) => request({ type: 'remove_ignored_domain', domain }),
  setRetention: (days: number | null) => request({ type: 'set_retention', days }),
  setTimeZone: (timeZone: 'local' | 'UTC') => request({ type: 'set_time_zone', timeZone }),
  exportData: (options: ExportOptions) => request({ type: 'export_data', options }),
  importData: (payload: unknown) => request({ type: 'import_data', payload }),
  deleteData: (options: DeleteOptions) => request({ type: 'delete_data', options }),
};

/** 从弹窗打开统计页。已经开着就切过去，不再多开一个标签页。 */
export async function openDashboard(href: string) {
  const url = new URL(href, location.href).href;
  const page = chrome.runtime.getURL('dashboard.html');
  const tabs = (await chrome.tabs.query({})).filter(tab => tab.url?.startsWith(page));
  const current = tabs.length > 1 ? await chrome.windows.getCurrent() : undefined;
  const tab = tabs.find(tab => tab.windowId === current?.id) ?? tabs[0];
  if (tab?.id === undefined) await chrome.tabs.create({ url });
  else {
    await chrome.tabs.update(tab.id, { active: true, ...(tab.url === url ? {} : { url }) });
    await chrome.windows.update(tab.windowId, { focused: true });
  }
  window.close();
}
