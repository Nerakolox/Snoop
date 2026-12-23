// node --test scripts/diagnostics/startup-modals.test.mjs
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
const { requestStartupModal } = await server.ssrLoadModule("/src/components/shared/startupModals.ts");
const { readGuide, saveGuide, advanceGuide } =
  await server.ssrLoadModule("/src/components/onboarding/featureGuide.ts");

function setup(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  globalThis.window = globalThis;
  globalThis.document = new EventTarget();
  document.documentElement = { dataset: {} };
  document.querySelector = () => null;
  const shown = [];
  const releases = [];
  function request(kind) {
    const release = requestStartupModal(kind, () => shown.push(kind));
    releases.push(release);
    return release;
  }
  t.after(() => {
    releases.forEach(release => release());
    delete globalThis.window;
    delete globalThis.document;
  });
  return { shown, request, tick: ms => t.mock.timers.tick(ms) };
}

test("先排优先级再等延迟；即使 React 还没挂载 dialog，也只放行一项", t => {
  const { shown, request, tick } = setup(t);
  request("qq");
  const closeLog = request("changelog");
  const closeUpdate = request("update");
  const closeTour = request("onboarding");
  tick(899);
  assert.deepEqual(shown, []);
  tick(10_000);
  assert.deepEqual(shown, ["onboarding"]);
  closeTour();
  tick(299);
  assert.deepEqual(shown, ["onboarding"]);
  tick(1000);
  assert.deepEqual(shown, ["onboarding", "update"]);
  closeUpdate();
  tick(1000);
  assert.deepEqual(shown, ["onboarding", "update", "changelog"]);
  closeLog();
  tick(1000);
  assert.deepEqual(shown, ["onboarding", "update", "changelog", "qq"]);
});

test("只驻留托盘时不消耗一次性邀请，恢复可见后再显示", t => {
  const { shown, request, tick } = setup(t);
  document.hidden = true;
  request("qq");
  tick(5000);
  assert.deepEqual(shown, []);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  tick(1000);
  assert.deepEqual(shown, ["qq"]);
});

test("等待手动弹窗退场，期间撤销的请求不会再弹", t => {
  const { shown, request, tick } = setup(t);
  document.querySelector = () => ({});
  request("qq");
  const cancel = request("update");
  tick(2000);
  assert.deepEqual(shown, []);
  cancel();
  tick(1000);
  assert.deepEqual(shown, []);
  document.querySelector = () => null;
  tick(1000);
  assert.deepEqual(shown, ["qq"]);
});

test("新功能提示排在启动弹窗后，窗口隐藏期间不消耗提示", t => {
  const { shown, request, tick } = setup(t);
  request("feature");
  const close = request("changelog");
  tick(2000);
  assert.deepEqual(shown, ["changelog"]);
  document.documentElement.dataset.windowHidden = "";
  close();
  tick(2000);
  assert.deepEqual(shown, ["changelog"]);
  delete document.documentElement.dataset.windowHidden;
  document.dispatchEvent(new Event("snoop-window-visibility"));
  tick(500);
  assert.deepEqual(shown, ["changelog", "feature"]);
});

test("高优先级请求可插队，但不打断已经打开的弹窗", t => {
  const { shown, request, tick } = setup(t);
  const closeLog = request("changelog");
  tick(1500);
  request("qq");
  const closeUpdate = request("update");
  tick(2000);
  assert.deepEqual(shown, ["changelog"]);
  closeLog();
  tick(1000);
  assert.deepEqual(shown, ["changelog", "update"]);
  closeUpdate();
  tick(1000);
  assert.deepEqual(shown, ["changelog", "update", "qq"]);
});

function mockStorage(t) {
  const storage = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return storage;
}

test("新用户只邀请一次，更新重启能续接，跳过导览或已完成旧版引导的用户不补弹", async t => {
  const { readFirstRunStage, markTourCompleted, markInviteShown } =
    await server.ssrLoadModule("/src/components/onboarding/firstRun.ts");
  const storage = mockStorage(t);
  assert.equal(readFirstRunStage(), "tour");
  markTourCompleted();
  assert.equal(readFirstRunStage(), "invite");
  markTourCompleted(false);
  assert.equal(readFirstRunStage(), null);
  markTourCompleted(true);
  markInviteShown();
  assert.equal(readFirstRunStage(), null);
  storage.clear();
  storage.set("snoop.onboarding.completed", "true");
  assert.equal(readFirstRunStage(), null);
});

const returning = { announce: true, wasAvailable: false, inSettings: false };

test("新安装不补发历史角标，升级亮点、设置角标与每个功能的进度相互独立", t => {
  const storage = mockStorage(t);
  const first = readGuide("websites");
  storage.set("snoop.onboarding.completed", "true");
  storage.set("snoop.app.lastRunVersion", "1.0.0");
  assert.equal(advanceGuide(undefined, "available", { ...returning, ...first }), "discovered");
  assert.equal(readGuide("websites").announce, true);
  assert.equal(advanceGuide(undefined, "unavailable", returning), undefined);
  assert.equal(advanceGuide(undefined, "available", returning), "new");
  saveGuide("websites", "new");
  assert.deepEqual(readGuide("websites"), { stage: "new", announce: false });
  assert.equal(advanceGuide("new", "available", { ...returning, inSettings: true }), "settings");
  saveGuide("websites", "discovered");
  assert.equal(readGuide("websites").stage, "discovered");
  saveGuide("websites", "showing");
  assert.equal(readGuide("websites").stage, "done");
  assert.equal(readGuide("another").announce, true);
});

test("只有已知空库首次出现来源才排队，已有记录、直接进入、清除再配对都静默", () => {
  const paired = { ...returning, wasAvailable: true };
  assert.equal(advanceGuide(undefined, "active", returning), "done");
  assert.equal(advanceGuide("discovered", "active", returning), "done");
  assert.equal(advanceGuide("new", "used", returning), "done");
  assert.equal(advanceGuide("settings", "active", paired), "pending");
  assert.equal(advanceGuide("discovered", "active", paired), "pending");
  assert.equal(advanceGuide("pending", "unavailable", returning), "pending");
  assert.equal(advanceGuide("pending", "active", returning), "pending");
  assert.equal(advanceGuide("pending", "used", paired), "done");
  assert.equal(advanceGuide("pending", "available", paired), "done");
  assert.equal(advanceGuide("showing", "unavailable", paired), "done");
  assert.equal(advanceGuide("done", "available", returning), "done");
  assert.equal(advanceGuide("done", "active", paired), "done");
});
