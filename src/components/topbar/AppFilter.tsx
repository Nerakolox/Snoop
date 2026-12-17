import { tr } from "../../i18n";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, LayoutGrid, Search, X } from "lucide-react";
import { fetchAppRankingInRange } from "../../data/client";
import { toMs } from "../../data/ranges";
import type { RawAppRank } from "../../data/types";
import { useContextActions, useContextState, type AdaptedRange } from "../../store/context";
import { formatDuration } from "../../utils/format";
import AppIcon from "../AppIcon";

export default function AppFilter({ visible, range }: { visible: boolean; range: AdaptedRange }) {
  const { appId, page } = useContextState();
  const { kind, anchor } = range;
  const actions = useContextActions();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousId = useRef(appId);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [rank, setRank] = useState<RawAppRank[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [names, setNames] = useState<Record<string, string>>({});
  const name = appId && Object.prototype.hasOwnProperty.call(names, appId) ? names[appId] : undefined;

  // 排行仅在菜单可见或需要解析外部下钻的应用名时拉取。切换到报告等页面时
  // 只保留名称缓存与全局筛选，不保留弹层和请求。
  const resolveName = visible && !open && appId && !name ? appId : null;
  const showRank = visible && open;
  useEffect(() => {
    if (!showRank && !resolveName) return;
    let cancelled = false;
    setStatus("loading");
    fetchAppRankingInRange(toMs(kind, anchor))
      .then((list) => {
        if (cancelled) return;
        const apps = list.filter((app) => app.app_bundle_id && app.app_bundle_id !== "unknown");
        setRank(apps);
        setNames((prev) => {
          const next = { ...prev };
          for (const app of apps) {
            if (app.app_name) next[app.app_bundle_id] = app.app_name;
          }
          return next;
        });
        setStatus("ready");
      })
      .catch((error) => {
        if (cancelled) return;
        console.error(tr("获取应用排行失败"), error);
        setStatus("failed");
      });
    return () => { cancelled = true; };
  }, [showRank, resolveName, kind, anchor]);

  useEffect(() => { setOpen(false); }, [page, visible]);

  useEffect(() => {
    if (!open) return;
    function onOutside(event: Event) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("focusin", onOutside);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("focusin", onOutside);
    };
  }, [open]);

  // 只有筛选值真正改变才提示，包括从概览、时间线等位置下钻。
  useLayoutEffect(() => {
    if (previousId.current === appId) return;
    previousId.current = appId;
    const chip = chipRef.current;
    if (!chip) return;
    chip.classList.remove("is-flash");
    void chip.offsetWidth;
    chip.classList.add("is-flash");
  }, [appId]);

  if (!visible) return null;
  const search = query.trim().toLowerCase();
  const matches = search
    ? rank.filter((app) => (app.app_name || app.app_bundle_id).toLowerCase().includes(search))
    : rank;

  function closeMenu() {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function pick(id: string | null) {
    actions.setApp(id);
    closeMenu();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const fromSearch = event.target instanceof HTMLInputElement;
    if (event.key === "Enter" && fromSearch && search && status === "ready" && matches.length) {
      event.preventDefault();
      pick(matches[0].app_bundle_id);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button"));
      const index = items.indexOf(event.target as HTMLElement);
      const offset = event.key === "ArrowDown" ? 1 : -1;
      items[(index + offset + items.length) % items.length]?.focus();
    }
  }

  return (
    <>
      <div className="topbar__divider" aria-hidden />
      <div
        className="topbar__app-filter"
        data-tour="app-filter"
        ref={rootRef}
        onKeyDown={(event) => {
          if (open && event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            closeMenu();
          }
        }}
      >
        <div
          className={`topbar__chip${appId ? " is-filtered" : ""}`}
          ref={chipRef}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) event.currentTarget.classList.remove("is-flash");
          }}
        >
          <button
            ref={triggerRef}
            type="button"
            data-tauri-drag-region="false"
            className="topbar__filter-btn"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => {
              setQuery("");
              setOpen(!open);
            }}
          >
            <span aria-hidden className="topbar__app-icon">
              {appId ? <AppIcon bundleId={appId} appName={name || appId} size={16} /> : <LayoutGrid size={15} />}
            </span>
            <span className="topbar__label">{name || appId || tr("全部应用")}</span>
            <ChevronDown className="topbar__filter-chevron" size={14} aria-hidden />
          </button>
          {appId && (
            <button
              type="button"
              className="topbar__chip-clear"
              data-tauri-drag-region="false"
              aria-label={tr("清除应用筛选")}
              onClick={() => pick(null)}
            >
              <X size={13} />
            </button>
          )}
        </div>

        {open && (
          <div
            className="topbar__app-menu"
            role="dialog"
            aria-label={tr("应用筛选")}
            data-tauri-drag-region="false"
            onKeyDown={onKeyDown}
          >
            <label className="topbar__search">
              <Search size={15} aria-hidden />
              <input
                autoFocus
                placeholder={tr("搜索应用")}
                aria-label={tr("搜索应用")}
                autoComplete="off"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  if (listRef.current) listRef.current.scrollTop = 0;
                }}
              />
            </label>
            <div className="topbar__app-menu-scroll scroll-area" ref={listRef}>
              {!search && (
                <button
                  type="button"
                  className="topbar__app-menu-item"
                  aria-pressed={!appId}
                  onClick={() => pick(null)}
                >
                  <LayoutGrid size={16} aria-hidden />
                  <span className="topbar__app-menu-name">{tr("全部应用")}</span>
                  {!appId && <Check size={15} aria-hidden />}
                </button>
              )}
              {status !== "ready" || matches.length === 0 ? (
                <div className="topbar__app-menu-empty" role="status">
                  {status === "loading" ? tr("加载中…") : status === "failed" ? tr("应用列表加载失败")
                    : search ? tr("未找到匹配的应用") : tr("该范围内暂无数据")}
                </div>
              ) : matches.map((app) => (
                <button
                  type="button"
                  key={app.app_bundle_id}
                  className="topbar__app-menu-item"
                  aria-pressed={appId === app.app_bundle_id}
                  onClick={() => pick(app.app_bundle_id)}
                >
                  <span className="topbar__app-icon" aria-hidden>
                    <AppIcon bundleId={app.app_bundle_id} appName={app.app_name} size={16} />
                  </span>
                  <span className="topbar__app-menu-name">{app.app_name || app.app_bundle_id}</span>
                  {appId === app.app_bundle_id && <Check size={14} aria-hidden />}
                  <span className="topbar__app-menu-time">{formatDuration(app.total_sec * 1000)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
