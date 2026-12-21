import type { DeleteOptions, ExportOptions, ExtensionMessage, MessageDataByType, MessageResponse } from '../shared/messages';
import type { StatsRange } from '../shared/types';

async function request<M extends ExtensionMessage>(message: M): Promise<MessageDataByType[M['type']]> {
  const response: MessageResponse<MessageDataByType[M['type']]> = await chrome.runtime.sendMessage(message);
  if (!response) throw new Error('后台暂时不可用，请重新打开插件');
  if (!response.ok) throw new Error(response.error);
  return response.data;
}

export const api = {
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
