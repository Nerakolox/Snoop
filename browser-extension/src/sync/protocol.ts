import { normalizeDomainInput } from '../core/domain';
import { hasFields } from '../data-management/normalization';
import type { DesktopRules } from './storage';

export const protocolVersion = 1;
export const hostName = import.meta.env?.MODE === 'development'
  ? 'org.feedra.snoop.dev.browser' : 'org.feedra.snoop.browser';

export function validId(value: unknown, length: 32 | 64 = 32): value is string {
  return typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
}

export function sequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function readRules(value: unknown): DesktopRules {
  if (!hasFields(value, ['rulesVersion', 'paused', 'ignoredDomains']) ||
      !sequence(value.rulesVersion) || !value.rulesVersion || typeof value.paused !== 'boolean' ||
      !Array.isArray(value.ignoredDomains) || value.ignoredDomains.length > 4096 ||
      value.ignoredDomains.some(item => typeof item !== 'string' || normalizeDomainInput(item) !== item)) {
    throw new Error('桌面端规则无效');
  }
  return { paused: value.paused, rulesVersion: value.rulesVersion, ignoredDomains: value.ignoredDomains };
}

export function sameRules(a: DesktopRules, b: DesktopRules): boolean {
  return a.rulesVersion === b.rulesVersion && a.paused === b.paused &&
    a.ignoredDomains.length === b.ignoredDomains.length &&
    a.ignoredDomains.every((rule, i) => b.ignoredDomains[i] === rule);
}

// Never display an untrusted host's raw message or error payload.
const problems: Record<string, string> = {
  unsupported_protocol: '通信版本不兼容，请更新插件或 Snoop。',
  desktop_offline: '请先启动本机的 Snoop 桌面端。',
  missing_host: '找不到配套的本机通信程序，请检查安装和扩展来源。',
  native_api_unavailable: '已授予本机通信权限，但浏览器尚未激活接口，请重新加载扩展或重启浏览器后重试。',
  permission: '本机通信权限未开启。允许后可重试连接。',
  source_busy: '此来源正在另一连接上使用，请检查浏览器配置文件。',
  pair_expired: '配对已过期，请重新连接。',
  pair_declined: '桌面端已拒绝此次连接。',
  invalid_binding: '桌面端已解除绑定，请断开后重新配对。',
  invalid_connection: '桌面端已关闭这次连接，请重新连接。若已解除绑定，请断开后重新配对。',
  not_paired: '配对已失效，请重新配对。',
  invalid_message: '无法识别通信消息，请检查插件和 Snoop 的版本。',
  invalid_activity: '当前网站或时间无效，请检查系统时间后重试。',
  request_limit: '连接数或消息大小达到上限，请稍后重试。',
  invalid_batch: '桌面端无法接收这批记录，请重试或跳过出错的记录。',
  expected_seq: '同步进度不一致，已停止发送。请断开后重新确认同步范围。',
  storage_unavailable: '同步存储暂时不可用，本地记录仍由插件管理。',
  timeout: '桌面端未及时响应。',
};

export function problemCode(code: unknown): string {
  return typeof code === 'string' && Object.hasOwn(problems, code) ? code : 'unknown';
}

export function problemLabel(code: unknown): string {
  return problems[problemCode(code)] ?? '连接中断，请检查桌面端后重试。';
}
