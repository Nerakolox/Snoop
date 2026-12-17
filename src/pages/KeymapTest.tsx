import { tr } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { CircleAlert, Keyboard, Pause, Play, RotateCcw, Trash2 } from "lucide-react";
import { LAYOUT, LAYOUT_MAX_X, LAYOUT_MAX_Y, inputKeyLabel, keyByCode } from "../keyboardLayout";
import KeyboardPanel from "../components/keyboard/KeyboardPanel";
import { KeySelectionProvider } from "../components/keyboard/KeySelectionContext";
import PageShell from "../components/PageShell";
import Tooltip from "../components/shared/Tooltip";
import "../styles/dev.css";

type LogEntry = {
  id: number;
  time: string;
  source: "DOM" | "System";
  eventType: "KeyPress" | "ButtonPress";
  code: string;
  label: string | null;
};

const MAX_LOG = 30;
const clock = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium", hourCycle: "h23" });
const board = {
  keys: LAYOUT, maxX: LAYOUT_MAX_X, maxY: LAYOUT_MAX_Y,
  keyCounts: {}, allKeyCounts: [],
};

let streamUpdate = Promise.resolve();

function setInputEventStream(enabled: boolean) {
  // 快速切页、暂停和 StrictMode 重挂载共用顺序，避免旧的关闭请求覆盖新的开启请求。
  const next = streamUpdate.then(() => invoke<void>("set_input_event_stream", { enabled }));
  streamUpdate = next.catch(console.error);
  return next;
}

export default function KeymapTest() {
  const [pressed, setPressed] = useState(new Set<string>());
  const [tested, setTested] = useState(new Set<string>());
  const [log, setLog] = useState<LogEntry[]>([]);
  const [paused, setPaused] = useState(false);
  const [stream, setStream] = useState<"connecting" | "ready" | "error">("connecting");
  const [unmatchedOnly, setUnmatchedOnly] = useState(false);
  const sequence = useRef(0);

  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    function press(code: string, source: LogEntry["source"], eventType: LogEntry["eventType"], mapped = false) {
      const mouse = eventType === "ButtonPress";
      const matched = !mouse && keyByCode(code);
      if (matched) {
        setPressed(prev => prev.has(code) ? prev : new Set(prev).add(code));
        setTested(prev => prev.has(code) ? prev : new Set(prev).add(code));
      }
      const now = new Date();
      const entry = {
        id: ++sequence.current, time: `${clock.format(now)}.${String(now.getMilliseconds()).padStart(3, "0")}`,
        source, eventType, code,
        label: mouse ? tr("鼠标按键") : matched ? inputKeyLabel(code) : mapped ? tr("配列外") : null,
      };
      setLog(prev => [entry, ...prev.slice(0, MAX_LOG - 1)]);
    }

    function release(code: string) {
      setPressed(prev => {
        if (!prev.has(code)) return prev;
        const next = new Set(prev);
        next.delete(code);
        return next;
      });
    }

    function onDown(e: KeyboardEvent) {
      const target = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || target?.closest("input, textarea, [contenteditable], [role=dialog]")) return;
      // 保留 Tab 导航和键盘激活按钮的默认行为。
      const activate = target?.closest("button") && (e.key === "Enter" || e.key === " ");
      if (e.key !== "Tab" && !activate) e.preventDefault();
      if (!e.repeat) press(e.code, "DOM", "KeyPress");
    }

    const onUp = (e: KeyboardEvent) => release(e.code);
    const resetPressed = () => setPressed(new Set());
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", resetPressed);

    setStream("connecting");
    void listen<{ event_type: string; code: string; mapped: boolean }>("input-event", ({ payload }) => {
      if (cancelled) return;
      const { event_type, code } = payload;
      if (event_type === "KeyPress" || event_type === "ButtonPress") press(code, "System", event_type, payload.mapped);
      else if (event_type === "KeyRelease") release(code);
    }).then(async stop => {
      if (cancelled) return stop();
      unlisten = stop;
      await setInputEventStream(true);
      if (!cancelled) setStream("ready");
    }).catch(() => { if (!cancelled) setStream("error"); });
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", resetPressed);
      unlisten?.();
      void setInputEventStream(false);
    };
  }, [paused]);

  const unmatched = log.filter(e => !e.label);
  const visible = unmatchedOnly ? unmatched : log;
  const status = paused ? tr("已暂停") : stream === "ready" ? tr("DOM + 系统监听中")
    : stream === "error" ? tr("仅 DOM · 系统监听不可用") : tr("正在连接系统监听…");

  return (
    <PageShell className="dev-page dev-keymap" fill stickyHeader header={
      <div className="dev-header">
        <h1>{tr("键盘映射测试")}</h1>
        <Tooltip content={tr("DOM 显示页面输入，系统监听显示平台上报的输入。同一按键可能产生两条日志。")}>
          <span className="dev-muted" role="status">
            <i className="dev-dot" data-live={!paused && stream === "ready"} />{status}
          </span>
        </Tooltip>
        <button className="dev-btn dev-actions" onClick={() => { setPressed(new Set()); setPaused(!paused); }}>
          {paused ? <><Play size={14} />{tr("继续监听")}</> : <><Pause size={14} />{tr("暂停监听")}</>}
        </button>
      </div>
    }>
      <section className="dev-panel dev-board" aria-label={tr("全尺寸键盘")}>
        <KeySelectionProvider value={{ testKeys: { pressed, tested } }}>
          <KeyboardPanel {...board} />
        </KeySelectionProvider>
        <div className="dev-progress">
          <span>{tr("已测试")} <b>{tested.size}</b> / {tr("{0} 个键", LAYOUT.length)}</span>
          <span className="dev-track" aria-hidden><i style={{ transform: `scaleX(${tested.size / LAYOUT.length})` }} /></span>
          <span className="dev-pressed">{pressed.size ? Array.from(pressed, inputKeyLabel).join(" + ") : tr("未按下")}</span>
          <button className="dev-link" disabled={!tested.size} onClick={() => setTested(new Set())}>
            <RotateCcw size={13} />{tr("重置进度")}
          </button>
        </div>
      </section>

      <section className="dev-panel dev-fill">
        <div className="dev-toolbar">
          <h2>{tr("输入日志")} <small>{tr("最近")} {MAX_LOG} {tr("条")}</small></h2>
          <div className="dev-actions">
            <button className="dev-link" aria-pressed={unmatchedOnly} onClick={() => setUnmatchedOnly(!unmatchedOnly)}>
              <CircleAlert size={14} />{tr("只看未映射 (")}{unmatched.length})
            </button>
            <button className="dev-link" disabled={!log.length} onClick={() => setLog([])}>
              <Trash2 size={14} />{tr("清空")}
            </button>
          </div>
        </div>
        <div className="dev-scroll scroll-area" key={String(unmatchedOnly)}>
          <table className="dev-table dev-log" aria-label={tr("输入日志")}>
            <thead>
              <tr><th>{tr("时间")}</th><th>{tr("来源")}</th><th>{tr("事件类型")}</th><th>{tr("W3C 键码")}</th><th>{tr("匹配键位")}</th></tr>
            </thead>
            <tbody>
              {visible.map(entry => (
                <tr key={entry.id} data-unmatched={!entry.label}>
                  <td>{entry.time}</td>
                  <td><span data-source={entry.source}>{entry.source}</span></td>
                  <td>{entry.eventType}</td><td>{entry.code || "—"}</td>
                  <td>{!entry.label ? tr("未映射") : entry.eventType === "ButtonPress" ? entry.label : <kbd>{entry.label}</kbd>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && <div className="dev-empty" role="status">
            <Keyboard size={22} />
            {unmatchedOnly ? tr("暂无未映射的按键") : paused ? tr("监听已暂停") : tr("按下任意键，查看对应键位和事件")}
          </div>}
        </div>
      </section>
    </PageShell>
  );
}
