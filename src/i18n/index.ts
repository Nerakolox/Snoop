import { useSyncExternalStore } from "react";
import annual from "./en/annual.json";
import app from "./en/app.json";
import insights from "./en/insights.json";
import messages from "./en/messages.json";
import reports from "./en/reports.json";
import settings from "./en/settings.json";

// 中文原文即消息键。英文词表约束调用点，未收录的外部内容保持原样。
const english = { ...annual, ...app, ...insights, ...messages, ...reports, ...settings };
export type Message = keyof typeof english;
export type Locale = "zh-CN" | "en-US";
export type Language = "system" | Locale;
const key = "language";
const listeners = new Set<() => void>();

function readLanguage(): Language {
  const saved = typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  return saved === "zh-CN" || saved === "en-US" ? saved : "system";
}

export function resolveLocale(language: Language, system: string): Locale {
  if (language !== "system") return language;
  return /^zh(?:[-_]|$)/i.test(system) ? "zh-CN" : "en-US";
}

let preference = readLanguage();
const currentLocale = () => resolveLocale(preference, globalThis.navigator?.language ?? "zh-CN");
let locale = currentLocale();
export const getLocale = () => locale;
export const isEnglish = () => getLocale() === "en-US";

function publish() {
  locale = currentLocale();
  document.documentElement.lang = locale;
  for (const listener of listeners) listener();
}

export function setLanguage(value: Language) {
  localStorage.setItem(key, value);
  preference = value;
  publish();
}

if (typeof window !== "undefined") {
  publish();
  window.addEventListener("languagechange", () => {
    if (preference === "system") publish();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) {
      preference = readLanguage();
      publish();
    }
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const useLanguage = () => useSyncExternalStore(subscribe, () => preference);
export const useLocale = () => useSyncExternalStore(subscribe, getLocale);

// {0} 可重排，{0|app|apps} 按同一参数选单复数。参数只插入一次，避免解释用户输入。
export function tr(message: Message, ...values: (string | number)[]): string {
  const text = isEnglish() ? english[message] ?? message : message;
  if (!values.length) return text;
  return text.replace(/\{(\d+)(?:\|([^|{}]*)\|([^|{}]*))?\}/g, (_, index, one, other) =>
    one == null ? String(values[index]) : Number(values[index]) === 1 ? one : other
  );
}

// 仅用于后端返回的固定功能说明，不处理用户数据或 AI 生成的正文。
export function featureText(value: string) {
  return Object.prototype.hasOwnProperty.call(english, value) ? tr(value as Message) : value;
}

const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
export function weekdayLabel(day: number) {
  return tr(weekdays[day % 7]);
}

// 日期和报告月历统一周一开头，中文显示一至日。
export function calendarWeek() {
  return [1, 2, 3, 4, 5, 6, 0].map(day => weekdayLabel(day).replace("周", ""));
}

export function monthYear(year: number, month: number) {
  return new Intl.DateTimeFormat(getLocale(), { year: "numeric", month: "short" }).format(new Date(year, month - 1, 1));
}

export function compactCount(n: number): string {
  if (n < 10_000) return n.toLocaleString(getLocale());
  return new Intl.NumberFormat(getLocale(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
}
