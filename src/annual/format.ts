// 年报数据格式化工具

export function formatMs(ms: number): string {
  const hours = Math.round(ms / 3600000);
  return hours.toLocaleString("zh-CN");
}

export function formatMsDecimal(ms: number, decimals = 1): string {
  const hours = ms / 3600000;
  return hours.toFixed(decimals);
}

export function formatLargeNumber(n: number): string {
  if (n >= 100000000) {
    return (n / 100000000).toFixed(1) + " 亿";
  } else if (n >= 10000) {
    return (n / 10000).toFixed(1) + " 万";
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
