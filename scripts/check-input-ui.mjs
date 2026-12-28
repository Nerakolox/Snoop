// Exercise the React components and their real navigation/status stores with
// isolated DOM storage. All system commands terminate at this in-memory mock.
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { act, createElement as h, Fragment } from "react";
import { createServer } from "vite";

const dom = new JSDOM('<body data-platform="windows"><main></main></body>', {
  url: "https://snoop.test/", pretendToBeVisual: true,
});
const { window } = dom;
const { document, localStorage, CustomEvent } = window;
Object.assign(globalThis, { window, document, localStorage, CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
localStorage.setItem("language", "zh-CN");
let scrolled;
window.HTMLElement.prototype.scrollIntoView = function () { scrolled = this; };
window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
window.HTMLDialogElement.prototype.close = function () { this.open = false; };
window.HTMLElement.prototype.getAnimations = () => [];
const { createRoot } = await import("react-dom/client");

const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const { emit } = await import("@tauri-apps/api/event");
const push = payload => emit("accessibility-permission", payload);
let mode = "normal";
let cancelOnce = true;
const writes = [];
const elevated = { revision: 1, listener: "running", granted: true, reason: "granted",
  elevated_window: { app_name: "Editor", timestamp_ms: 42 } };
mockIPC(async (command, args) => {
  if (command === "get_accessibility_status") return elevated;
  if (command === "get_settings") return { collection_paused: false, close_to_tray: true, ignore_list: [] };
  assert.equal(command, "windows_autostart");
  if (args.mode) {
    writes.push(args.mode);
    if (args.mode === "admin" && cancelOnce) {
      cancelOnce = false;
      throw "cancelled";
    }
    mode = args.mode;
  }
  return { mode, elevated: false };
}, { shouldMockEvents: true });

const mocks = new Map([
  ["../hooks/useDayRollover", "export const useDayRollover = () => {};"],
  ["../accessibility/usePermissionGuide", "export const usePermissionGuide = () => ({});"],
  ["../components/onboarding/FeatureGuideProvider", "export const useFeatureGuide = () => ({});"],
  ["../components/onboarding/OnboardingProvider", "export const useOnboarding = () => ({});"],
  ["../components/changelog/ChangelogProvider", "export const useChangelogDialog = () => ({});"],
  ["../components/DatabaseUpgrade", "export const DatabaseUpgrade = () => null;"],
  ["../holidays/calendar", "export const holidays = [], previewDates = {};"],
  ["../ai/client", "export const getAiConfig = async () => ({});"],
  ["../ai/master", "export const useAiEnabled = () => [false], setAiEnabled = () => {};"],
  ["../categories/store", "export const useCategories = () => [], fillOf = () => '';"],
  ["../../data/useKeyCounts", "export const useKeyCounts = () => ({ counts: {} });"],
  ["../../keyboardLayout", "export const displayLabelByCode = code => code;"],
]);
const server = await createServer({
  configFile: false, esbuild: { jsx: "automatic" },
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  plugins: [{
    name: "input-component-fixtures", enforce: "pre",
    resolveId(id) {
      if (id.endsWith("/shared/Toast")) mocks.set(id, "export const useToast = () => ({show() {}});");
      if (id.endsWith("/shared/Tooltip")) mocks.set(id, "export default ({ children }) => children;");
      if (/^\.\/settings\/(?!Controls)/.test(id) || /\/(ReleaseArt|HolidayNote|QQGroupInvite)$/.test(id)) {
        mocks.set(id, "export default () => null;");
      }
      return mocks.has(id) ? "\0fixture:" + id : null;
    },
    load(id) { return id.startsWith("\0fixture:") ? mocks.get(id.slice(9)) : null; },
  }],
});
const root = createRoot(document.querySelector("main"));
try {
  const load = path => server.ssrLoadModule("/src/" + path);
  const { ContextProvider, useContextState } = await load("store/context.tsx");
  const { default: Banner } = await load("components/AccessibilityBanner.tsx");
  const { default: Preview } = await load("pages/PopupPreview.tsx");
  const { default: Settings } = await load("pages/Settings.tsx");
  const { InputMetrics } = await load("components/overview/OverviewMetrics.tsx");
  const { summarize, coverageLabel } = await load("components/overview/overviewData.ts");
  const { setLanguage } = await load("i18n/index.ts");
  for (const locale of ["en-US", "ja-JP", "ko-KR"]) {
    setLanguage(locale);
    assert.notEqual(coverageLabel("partial"), "仅部分时段有输入数据");
    assert.notEqual(coverageLabel("partial"), coverageLabel("none"));
  }
  setLanguage("zh-CN");
  const date = "2026-12-17";
  const stats = summarize("day", date, [{
    bucket_start: new Date(2026, 11, 17, 12).getTime(), duration_ms: 5000,
    input_available: false, key_total: 3, mouse_left: 2, mouse_right: 0, mouse_move_dist: 0, scroll_dist: 0,
  }], date, 15);
  const { useAccessibilityStatus } = await load("accessibility/status.ts");
  function Route() {
    useAccessibilityStatus();
    const { page } = useContextState();
    return page === "settings" ? h(Settings) : h(Preview);
  }
  const render = key => act(async () => {
    root.render(h(ContextProvider, null, h(Fragment, null, h(Banner, { key }), h(Route),
      h(InputMetrics, { source: stats, stats, kind: "day", anchor: date, appId: null, cursor: null }))));
  });
  const find = selector => document.querySelector(selector);
  const click = async (selector, label) => {
    const item = [...document.querySelectorAll(selector)].find(node =>
      node.getAttribute("aria-label") === label || node.textContent.trim() === label);
    assert.ok(item, label);
    assert.notEqual(item.getAttribute("aria-disabled"), "true");
    await act(async () => item.click());
  };
  const banner = ".accessibility-banner";
  const notice = "hide_elevated_input_notice";
  const admin = '[role="switch"][aria-label="以管理员身份自启"]';
  await render(0);
  assert.match(find('[data-metric="keys"] .ov-number').textContent, /^3/);
  assert.match(find('[data-metric="clicks"] .ov-number').textContent, /^2/);
  assert.match(find(".ov-input-detail").textContent, /仅部分时段有输入数据/);
  assert.ok(find(banner));
  for (const label of ["关闭", "不再提示"]) {
    await click(".dev-banner button", "管理员窗口");
    await click(banner + " button", label);
    assert.equal(find(banner), null);
    assert.equal(localStorage.getItem(notice), null);
    await click(".dev-banner button", "真实状态");
    assert.ok(find(banner));
  }
  await click(banner + " button", "关闭");
  assert.equal(find(banner), null);
  assert.equal(localStorage.getItem(notice), null);
  await render(1);
  await click(banner + " button", "不再提示");
  assert.equal(localStorage.getItem(notice), "true");
  await render(2);
  assert.equal(find(banner), null);
  await act(async () => push({ ...elevated, revision: 2, granted: false, listener: "recovering", reason: "listener_error" }));
  assert.match(find(banner).textContent, /正在恢复键鼠监听/);
  await act(async () => push({ ...elevated, revision: 3 }));
  assert.equal(find(banner), null);
  await click(".dev-banner button", "管理员窗口");
  await click(banner + " button", "前往设置");
  assert.equal(find(banner), null); // unmount clears preview and restores real dismissal
  assert.equal(scrolled, find(".pref-window"));
  assert.match(scrolled.textContent, /Editor/);
  await click(".pref-window button", "开机自启");
  assert.equal(mode, "off");
  await click(admin, "以管理员身份自启");
  assert.equal(mode, "off");
  assert.equal(find(admin).getAttribute("aria-checked"), "false");
  assert.equal(find("dialog"), null);
  await click(admin, "以管理员身份自启");
  assert.deepEqual(writes, ["off", "admin", "admin"]);
  assert.equal(find(admin).getAttribute("aria-checked"), "true");
  assert.match(find("dialog[open]").textContent, /立即以管理员身份重启/);
  await click("dialog button", "稍后");
  assert.equal(find("dialog"), null);
  assert.match(scrolled.textContent, /重启 Snoop 后以管理员身份生效/);
  console.log("Mounted overview, preview, real dismissal, recovery, settings and Off → Admin checks passed.");
} finally {
  await act(async () => root.unmount());
  await server.close();
  dom.window.close();
  clearMocks();
}
