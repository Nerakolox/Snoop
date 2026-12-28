import { tr, getLocale } from "../i18n";
import { memo, useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { MousePointerClick, RefreshCw, X } from "lucide-react";
import { bucketWithThresholds, computePercentileThresholds, intensityVar } from "../analytics";
import { getLayoutForId, inputKeyLabel, type LayoutKey } from "../keyboardLayout";
import { getSavedLayoutId, isCustomLayoutId } from "../layouts";
import { SCALER_PAD_X, SCALER_PAD_Y } from "../layouts/metrics";
import { useInputData } from "../components/keyboard/inputData";
import InputControls from "../components/keyboard/InputControls";
import InputMetrics from "../components/keyboard/InputMetrics";
import TopKeysPanel from "../components/keyboard/TopKeysPanel";
import MousePanel from "../components/keyboard/MousePanel";
import KeyboardPanel from "../components/keyboard/KeyboardPanel";
import InputKeyboard3D, { usesWebView2Suspend } from "../components/keyboard/InputKeyboard3D";
import { holidayForDate } from "../holidays/calendar";
import KeyDetailPanel from "../components/keyboard/KeyDetailPanel";
import { KeySelectionProvider } from "../components/keyboard/KeySelectionContext";
import PageShell from "../components/PageShell";
import Tooltip from "../components/shared/Tooltip";
import { adaptKind, useContextActions, useContextState, useToday } from "../store/context";
import { periodText } from "../utils/format";

const FlatKeyboard = memo(KeyboardPanel);
const Mouse = memo(MousePanel);
const LEVELS = [0, 1, 2, 3, 4] as const;

const RETAIN_MS = 30_000;

export default function Keyboard({ active }: { active: boolean }) {
  const state = useContextState();
  const today = useToday();
  const [retained, setRetained] = useState(false);
  const [hiddenReleased, setHiddenReleased] = useState(false);

  useEffect(() => {
    if (usesWebView2Suspend()) return;
    let timer: number | undefined;
    const clearTimer = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    const syncVisibility = () => {
      clearTimer();
      if (!document.hidden) {
        setHiddenReleased(false);
        return;
      }
      timer = window.setTimeout(() => {
        timer = undefined;
        setHiddenReleased(true);
      }, RETAIN_MS);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      clearTimer();
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, []);

  useEffect(() => {
    if (hiddenReleased && !active) {
      setRetained(false);
      return;
    }
    if (active) {
      setRetained(true);
      return;
    }
    if (!retained) return;
    const release = () => setRetained(false);
    const timer = window.setTimeout(release, RETAIN_MS);
    window.addEventListener("kb-render-mode-change", release);
    window.addEventListener("kle-layout-change", release);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("kb-render-mode-change", release);
      window.removeEventListener("kle-layout-change", release);
    };
  }, [active, retained, hiddenReleased]);

  if (hiddenReleased || (!active && !retained)) return null;
  return (
    <div hidden={!active}>
      <KeyboardView active={active} state={state} today={today} />
    </div>
  );
}

const KeyboardView = memo(function KeyboardView({ active, state, today }: {
  active: boolean;
  state: ReturnType<typeof useContextState>;
  today: string;
}) {
  const { appId, selectedKey } = state;
  const actions = useContextActions();
  const { kind, anchor } = adaptKind("input", state, today);
  const {
    stats, counts, allCounts, range, activityLoading, keysLoading, activityFailed, keysFailed, retry, appName, hasBuckets,
  } = useInputData(kind, anchor, appId, active);

  const [renderMode, setRenderMode] = useState<"2d" | "3d">(
    () => (localStorage.getItem("kb_render_mode") as "2d" | "3d") ?? "2d"
  );
  const [invertDragX, setInvertDragX] = useState(
    () => localStorage.getItem("kb3d_invert_drag_x") === "true"
  );
  const [invertDragY, setInvertDragY] = useState(
    () => localStorage.getItem("kb3d_invert_drag_y") === "true"
  );
  const [layoutId, setLayoutId] = useState(() => getSavedLayoutId());
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
  const { keys: layoutKeys, maxX: layoutMaxX, maxY: layoutMaxY } = useMemo(
    () => getLayoutForId(layoutId),
    [layoutId]
  );

  useEffect(() => {
    const onMode = (e: Event) => setRenderMode((e as CustomEvent<"2d" | "3d">).detail);
    const onInvX = (e: Event) => setInvertDragX((e as CustomEvent<boolean>).detail);
    const onInvY = (e: Event) => setInvertDragY((e as CustomEvent<boolean>).detail);
    const onLayout = (e: Event) => setLayoutId((e as CustomEvent<string>).detail);
    window.addEventListener("kb-render-mode-change", onMode);
    window.addEventListener("kb3d-invert-drag-x-change", onInvX);
    window.addEventListener("kb3d-invert-drag-y-change", onInvY);
    window.addEventListener("kle-layout-change", onLayout);
    return () => {
      window.removeEventListener("kb-render-mode-change", onMode);
      window.removeEventListener("kb3d-invert-drag-x-change", onInvX);
      window.removeEventListener("kb3d-invert-drag-y-change", onInvY);
      window.removeEventListener("kle-layout-change", onLayout);
    };
  }, []);

  const [keyHover, setKeyHover] = useState<string | null>(null);
  const [rankHover, setRankHover] = useState<string | null>(null);
  const [levelHover, setLevelHover] = useState<number | null>(null);
  useEffect(() => {
    setKeyHover(null);
    setRankHover(null);
    setLevelHover(null);
  }, [layoutId, renderMode, range, appId, active]);

  const select = useCallback((code: string) => {
    actions.setSelectedKey(selectedKey === code ? null : code);
  }, [actions, selectedKey]);

  useEffect(() => {
    if (!active || !selectedKey) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const el = event.target;
      if (el !== document.body && !(el instanceof Element && el.closest(".kb-page"))) return;
      if (!document.querySelector('[aria-modal="true"]')) actions.setSelectedKey(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [active, actions, selectedKey]);

  const selection = useMemo(() => {
    function indexOf(code: string | null) {
      if (code == null) return null;
      const index = layoutKeys.findIndex((key) => key.code === code);
      return index < 0 ? null : index;
    }
    return {
      live: active,
      selectedIndex: indexOf(selectedKey),
      previewIndex: indexOf(rankHover),
      onKeyClick: (key: LayoutKey) => { if (key.code) select(key.code); },
      onPreview: setKeyHover,
    };
  }, [active, layoutKeys, selectedKey, rankHover, select]);

  const heat = useMemo(() => {
    const thresholds = computePercentileThresholds(allCounts);
    const levels = LEVELS.map(() => ({ size: 0, min: Infinity, max: 0 }));
    for (const key of layoutKeys) {
      if (!key.code) continue;
      const n = counts[key.code] ?? 0;
      const group = levels[bucketWithThresholds(n, thresholds)];
      group.size++;
      group.min = Math.min(group.min, n);
      group.max = Math.max(group.max, n);
    }
    const mapped = levels.reduce((sum, level) => sum + level.size, 0);
    const tips = levels.map(({ size, min, max }) => {
      if (!size) return tr("该档没有按键");
      const label = min === max ? min.toLocaleString(getLocale()) : `${min.toLocaleString(getLocale())}–${max.toLocaleString(getLocale())}`;
      return tr("{0} · {1} 个键", !max ? tr("未使用") : label + tr(" 次"), size);
    });
    return { tips, mapped, used: mapped - levels[0].size };
  }, [counts, allCounts, layoutKeys]);
  const board = { keys: layoutKeys, keyCounts: counts, allKeyCounts: allCounts, maxX: layoutMaxX, maxY: layoutMaxY };
  const is3d = renderMode === "3d";
  const scope = JSON.stringify([kind, anchor, appId]);
  const emptyMessage = keysLoading ? tr("正在读取按键记录") : keysFailed ? tr("无法读取按键排行") :
    appId ? tr("这个应用没有按键记录") : hasBuckets ? tr("这段时间没有按键记录") : tr("暂无输入记录，试试其他日期");
  const noActivity = activityFailed && !hasBuckets;
  const panelLoading = selectedKey ? keysLoading : activityLoading;
  const panelFailed = selectedKey ? keysFailed : noActivity;

  return (
    <PageShell className="kb-page" header={
      <div className="kb-heading">
        <h1>{tr("键鼠输入")}</h1>
        <span>{periodText(kind, anchor, today)}</span>
        {appName && (
          <button className="kb-filter" type="button" aria-label={tr("清除 {0} 筛选", appName)}
            onClick={() => actions.setApp(null)}>
            <span>{appName}</span><X size={12} />
          </button>
        )}
        {active && <InputControls layoutId={layoutId} mode={renderMode} />}
      </div>
    }>
      {stats.hasGap && (
        <div role="status" className="kb-error">{tr("所选时段的键鼠记录不完整，零次不代表没有输入。")}</div>
      )}
      {(activityFailed || keysFailed) && (
        <div role="alert" className="kb-error">
          {activityFailed && keysFailed ? tr("输入记录读取失败") : keysFailed ? tr("按键记录读取失败") :
            hasBuckets ? tr("活动刷新失败，正在显示上次的活动记录") : tr("活动记录读取失败")}
          <button type="button" onClick={retry}><RefreshCw size={14} />{tr("重试")}</button>
        </div>
      )}
      <section className="kb-hero kb-panel" data-loading={activityLoading} aria-busy={keysLoading} aria-label={tr("键盘热力图")}>
        <InputMetrics stats={stats} unavailable={noActivity} />
        <div className="kb-hero-stage" data-heat={is3d ? undefined : levelHover} key={renderMode + layoutId}
          data-builtin={!isCustomLayoutId(layoutId)}
          inert={keysLoading || keysFailed}
          style={{
            "--aspect": layoutMaxX / layoutMaxY,
            "--pad-x": `${SCALER_PAD_X}px`,
            "--pad-y": is3d ? "0px" : `${SCALER_PAD_Y}px`,
          } as CSSProperties}>
          <KeySelectionProvider value={selection}>
            {/* 三维场景只在挂载时读取几何，换配列时重建。 */}
            {is3d ? (
              <InputKeyboard3D {...board} active={active} controlsHost={controlsHost} heatLevel={levelHover}
                holiday={kind === "day" && anchor === today && appId === null ? holidayForDate(today) : null}
                invertDragX={invertDragX} invertDragY={invertDragY} />
            ) : <FlatKeyboard {...board} />}
          </KeySelectionProvider>
        </div>
        <footer className="kb-hero-foot">
          {keysLoading || keysFailed
            ? <span role="status">{keysLoading ? tr("正在读取按键记录…") : tr("按键热力暂不可用")}</span>
            : <span>{tr("已使用")} <b>{heat.used}</b> / {tr("{0} 个键", heat.mapped)}</span>}
          {active && !keysLoading && !keysFailed && <div className="kb-legend" aria-label={tr("按键次数从少到多")} onMouseLeave={() => setLevelHover(null)}>
            {tr("少")}
            {LEVELS.map((level) => (
              <Tooltip key={level} delay={90} content={heat.tips[level]}>
                <span onMouseEnter={() => setLevelHover(level)} onMouseLeave={() => setLevelHover(null)}>
                  <i style={{ background: is3d ? `var(--kb3d-key-${level})` : intensityVar(level) }} />
                </span>
              </Tooltip>
            ))}
            {tr("多")}
          </div>}
          {is3d && <div ref={setControlsHost} className="kb-view-tools" inert={keysLoading || keysFailed} />}
          {selectedKey ? (
            <button type="button" className="kb-clear" onClick={() => actions.setSelectedKey(null)}>
              {selection.selectedIndex == null ? tr("{0} · 不在当前配列", inputKeyLabel(selectedKey)) : <><kbd>Esc</kbd> {tr("取消选择")}</>}
            </button>
          ) : !keysLoading && !keysFailed && (
            <span className="kb-hint"><MousePointerClick size={14} />
              {is3d ? tr("拖动旋转 · 滚轮缩放 · 点击选键") : tr("点击按键查看详情")}
            </span>
          )}
        </footer>
      </section>
      <div className="kb-aux" aria-busy={keysLoading}>
        <TopKeysPanel key={scope} counts={counts} allCounts={allCounts} selected={selectedKey}
          preview={keyHover} onPreview={setRankHover} onSelect={select} emptyMessage={emptyMessage} />
          {!active ? null : panelLoading ? (
          <div className="kb-panel"><div className="kb-placeholder" /></div>
        ) : panelFailed ? (
          <div className="kb-panel"><div className="kb-empty">{selectedKey ? tr("单键详情暂不可用") : tr("鼠标记录暂不可用")}</div></div>
        ) : selectedKey === null ? <Mouse mouse={stats.mouse} /> : (
          <KeyDetailPanel key={scope + selectedKey} code={selectedKey}
            totalCount={counts[selectedKey] ?? 0} range={range} appId={appId} />
        )}
      </div>
    </PageShell>
  );
}, (previous, next) => !previous.active && !next.active ||
  previous.active === next.active && previous.state === next.state && previous.today === next.today);
