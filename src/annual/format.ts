import { tr, compactCount, isEnglish, getLocale } from "../i18n";
// 年报数据格式化工具

export function formatMs(ms: number): string {
  const hours = Math.round(ms / 3600000);
  return hours.toLocaleString(getLocale());
}

export function formatMsDecimal(ms: number, decimals = 1): string {
  const hours = ms / 3600000;
  return hours.toFixed(decimals);
}

export function formatDuration(ms: number): string {
  if (ms <= 0) return tr("0 分钟");
  if (ms < 60000) return tr("不足 1 分钟");
  const total = Math.floor(ms / 60000);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours ? tr("{0} 小时{1}", hours, minutes ? tr(" {0} 分", minutes) : "") : tr("{0} 分钟", minutes);
}

export function formatLargeNumber(n: number): string {
  if (isEnglish()) return compactCount(n);
  if (n >= 100000000) {
    return String(Math.round(n / 10000000) / 10) + tr(" 亿");
  } else if (n >= 10000) {
    return String(Math.round(n / 1000) / 10) + tr(" 万");
  }
  return n.toLocaleString(getLocale());
}

export function formatDate(dateStr: string): string {
  const [year, month, day] = dateStr.split("-");
  return tr("{0} 年 {1} 月 {2} 日", year, parseInt(month, 10), parseInt(day, 10));
}

export function formatMonthDay(dateStr: string): string {
  const [, month, day] = dateStr.split("-");
  return `${parseInt(month, 10)}.${day}`;
}

export function formatTime(timeStr: string): string {
  return timeStr.substring(0, 5);
}

export function formatSealDate(ms: number): string {
  const date = new Date(ms);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${year}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
}
