import { useSyncExternalStore } from "react";
import annual from "./en/annual.json";
import app from "./en/app.json";
import insights from "./en/insights.json";
import messages from "./en/messages.json";
import reports from "./en/reports.json";
import settings from "./en/settings.json";
import annualJA from "./ja/annual.json";
import appJA from "./ja/app.json";
import insightsJA from "./ja/insights.json";
import messagesJA from "./ja/messages.json";
import reportsJA from "./ja/reports.json";
import settingsJA from "./ja/settings.json";
import annualKO from "./ko/annual.json";
import appKO from "./ko/app.json";
import insightsKO from "./ko/insights.json";
import messagesKO from "./ko/messages.json";
import reportsKO from "./ko/reports.json";
import settingsKO from "./ko/settings.json";

// 中文原文即消息键。英文词表约束调用点，未收录的外部内容保持原样。
const english = { ...annual, ...app, ...insights, ...messages, ...reports, ...settings };
export type Message = keyof typeof english;
export const languageNames = {
  "zh-CN": "简体中文",
  "en-US": "English",
  "ja-JP": "日本語",
  "ko-KR": "한국어",
} as const;
export type Locale = keyof typeof languageNames;
export const locales = Object.keys(languageNames) as Locale[];
const dictionaries: Record<Exclude<Locale, "zh-CN">, Record<Message, string>> = {
  "en-US": english,
  "ja-JP": { ...annualJA, ...appJA, ...insightsJA, ...messagesJA, ...reportsJA, ...settingsJA },
  "ko-KR": { ...annualKO, ...appKO, ...insightsKO, ...messagesKO, ...reportsKO, ...settingsKO },
};
export type Language = "system" | Locale;
const key = "language";
const listeners = new Set<() => void>();
let languageTransitionId = 0;

function languageMotionEnabled() {
  if (typeof document === "undefined" || typeof window === "undefined" || !document.body) return false;
  return !!document.body
    && localStorage.getItem("page_transition_enabled") !== "false"
    && (typeof window.matchMedia !== "function" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function textElements() {
  return Array.from(document.body.querySelectorAll<HTMLElement>("*"))
    .filter((element) => {
      if (element.tagName === "OPTION") return false;
      if (element.closest("svg, script, style")) return false;
      if (element.tagName !== "SELECT" && element.children.length > 0) return false;
      return !!element.textContent?.trim();
    });
}

function animateLanguageText(before: Map<HTMLElement, string>, transitionId: number) {
  if (transitionId !== languageTransitionId) return;
  for (const element of textElements()) {
    const previous = before.get(element);
    if (previous !== undefined && previous === element.textContent) continue;
    if (!element.getClientRects().length || typeof element.animate !== "function") continue;
    const color = getComputedStyle(element).color;
    const animation = element.animate(
      [{ color: "transparent" }, { color }],
      { duration: 190, easing: "cubic-bezier(.22,.68,.28,1)", fill: "both" },
    );
    void animation.finished.then(() => animation.cancel()).catch(() => {});
  }
}

function scheduleLanguageTextAnimation(before: Map<HTMLElement, string>) {
  const transitionId = ++languageTransitionId;
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => animateLanguageText(before, transitionId));
  } else {
    setTimeout(() => animateLanguageText(before, transitionId), 0);
  }
}

function readLanguage(): Language {
  const saved = typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  return locales.find(locale => locale === saved) ?? "system";
}

export function resolveLocale(language: Language, system: string): Locale {
  if (language !== "system") return language;
  const primary = system.split(/[-_]/, 1)[0].toLowerCase();
  return locales.find(locale => locale.startsWith(primary + "-")) ?? "en-US";
}

let preference = readLanguage();
const currentLocale = () => resolveLocale(preference, globalThis.navigator?.language ?? "zh-CN");
let locale = currentLocale();
export const getLocale = () => locale;
export const isEnglish = () => getLocale() === "en-US";
export const isChinese = () => getLocale() === "zh-CN";

function publish() {
  locale = currentLocale();
  document.documentElement.lang = locale;
  for (const listener of listeners) listener();
}

export function setLanguage(value: Language) {
  const previousLocale = locale;
  const nextLocale = resolveLocale(value, globalThis.navigator?.language ?? "zh-CN");
  const before = previousLocale !== nextLocale && languageMotionEnabled()
    ? new Map(textElements().map(element => [element, element.textContent ?? ""]))
    : null;
  localStorage.setItem(key, value);
  preference = value;
  publish();
  if (before && locale !== previousLocale) scheduleLanguageTextAnimation(before);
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
  const text = locale === "zh-CN" ? message : dictionaries[locale][message] ?? message;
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
