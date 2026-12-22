import type { HistorySelection } from './storage';

export type SyncPhase = 'off' | 'connecting' | 'pairing' | 'consent' | 'connected' | 'offline' | 'attention';
export interface SyncStatus {
  phase: SyncPhase;
  bound: boolean;
  pending: number;
  lastAckAt: number | null;
  paused: boolean;
  localPaused: boolean;
  ignoredDomains: string[];
  code?: string;
  // A one-use scope prompt is tied to the approved Port, never to a later pairing.
  prompt?: string;
  problem?: string;
  failedSeq?: number;
}
export type SyncMessage =
  | { type: 'sync_status' | 'sync_connect' | 'sync_disconnect' }
  | { type: 'sync_preview' | 'sync_authorize' | 'sync_history'; selection: HistorySelection; prompt: string }
  | { type: 'sync_skip'; seq: number; prompt: string };

export const phaseLabel: Record<SyncPhase, string> = {
  off: '未连接', connecting: '连接中', pairing: '等待确认', consent: '选择同步范围',
  connected: '已连接', offline: '桌面端离线', attention: '需处理',
};

export const deletionNotice = '仅清除本插件中的记录。已同步到 Snoop 桌面端的副本仍会保留，请在桌面端单独清除。刚发出的记录也可能已被接收。';
