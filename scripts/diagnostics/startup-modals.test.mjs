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

function setup(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  globalThis.window = globalThis;
  globalThis.document = new EventTarget();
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

test("新用户只邀请一次，更新重启能续接，已完成旧版引导的用户不补弹", async t => {
  const { readFirstRunStage, markTourCompleted, markInviteShown } =
    await server.ssrLoadModule("/src/components/onboarding/firstRun.ts");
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
  assert.equal(readFirstRunStage(), "tour");
  markTourCompleted();
  assert.equal(readFirstRunStage(), "invite");
  markInviteShown();
  assert.equal(readFirstRunStage(), null);
  storage.clear();
  storage.set("snoop.onboarding.completed", "true");
  assert.equal(readFirstRunStage(), null);
});
