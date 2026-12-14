// 年报数据格式化工具

export function formatMs(ms: number): string {
  const hours = Math.round(ms / 3600000);
  return hours.toLocaleString("zh-CN");
}

export function formatMsDecimal(ms: number, decimals = 1): string {
  const hours = ms / 3600000;
  return hours.toFixed(decimals);
}

export function formatDuration(ms: number): string {
  if (ms <= 0) return "0 分钟";
  if (ms < 60000) return "不足 1 分钟";
  const total = Math.floor(ms / 60000);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours ? `${hours} 小时${minutes ? ` ${minutes} 分` : ""}` : `${minutes} 分钟`;
}

export function formatLargeNumber(n: number): string {
  if (n >= 100000000) {
    return String(Math.round(n / 10000000) / 10) + " 亿";
  } else if (n >= 10000) {
    return String(Math.round(n / 1000) / 10) + " 万";
  }
  return n.toLocaleString("zh-CN");
}

export function formatDate(dateStr: string): string {
  const [year, month, day] = dateStr.split("-");
  return `${year} 年 ${parseInt(month, 10)} 月 ${parseInt(day, 10)} 日`;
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
