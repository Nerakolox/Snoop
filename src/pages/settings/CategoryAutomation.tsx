import { tr } from "../../i18n";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Check, ChevronDown, Loader2, RefreshCw, Sparkles, Undo2, X } from "lucide-react";
import type { ClassifyScope } from "../../categories/types";
import type { ClassifyStatus } from "../../ai/types";
import { getAiConfig, getAiFeatures } from "../../ai/client";
import { allowed, enabled } from "../../components/ai/access";
import { useContextActions } from "../../store/context";
import SettingsDialog from "../../components/SettingsDialog";
import { SnoopCatFace } from "../../components/shared/SnoopCatFace";

const scopes = [
  { id: "unclassified", get label() { return tr("仅未分类"); }, get hint() { return tr("只处理尚未归类的应用"); } },
  { id: "all_skip_manual", get label() { return tr("全部，保留手动"); }, get hint() { return tr("重新分类，跳过手动指定的应用"); } },
  { id: "all_override", get label() { return tr("全部，覆盖手动"); }, get hint() { return tr("重新分类，包括手动指定的应用"); } },
] as const;

export default function CategoryAutomation({ status, busy, disabled, message, onRun, onUndo, onDismiss, onRetry }: {
  status: ClassifyStatus | null | undefined;
  busy: boolean;
  disabled: boolean;
  message: string;
  onRun: (scope: ClassifyScope) => void;
  onUndo: () => void;
  onDismiss: () => void;
  onRetry: () => void;
}) {
  const [scope, setScope] = useState<ClassifyScope>("unclassified");
  const [open, setOpen] = useState(false);
  const actions = useContextActions();
  const [setup, setSetup] = useState<{ reason: string; general?: boolean }>();
  // 与 AI 页共用可用性判断。查询失败时仍保留原入口，由后端返回实际状态。
  useEffect(() => {
    let current = true;
    Promise.all([getAiConfig(), getAiFeatures()]).then(([config, features]) => {
      if (!current) return;
      const feature = features.find(f => f.id === "ai.app-classify");
      if (!config.enabled) setSetup({ reason: tr("AI 功能已关闭"), general: true });
      else if (!config.has_key || !config.model.trim()) setSetup({ reason: tr("尚未配置 AI 服务") });
      else if (feature && !allowed(feature, config.tier, config.window_titles_enabled)) {
        setSetup({ reason: tr("需要允许发送应用名（{0}）", feature.required_tier) });
      } else if (feature && !enabled(feature, config)) setSetup({ reason: tr("AI 应用分类已关闭") });
    }).catch(() => { /* 启动分类时会再次检查权限。 */ });
    return () => { current = false; };
  }, []);

  const [confirm, setConfirm] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const running = busy || status?.running;
  const choice = scopes.find(o => o.id === scope)!;
  const counts = status && {
    unclassified: status.queue_len,
    all_skip_manual: Math.max(0, status.total_apps - status.manual_count),
    all_override: status.total_apps,
  };

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function dismiss() {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }

  return (
    <section className="pref-card cat-auto" aria-label={tr("自动分类")} data-running={!!running}>
      <SortingCat />
      <div className="cat-auto-copy">
        <h2>{tr("自动分类")}{setup && !running && <small>{setup.reason}</small>}</h2>
        <p aria-live="polite">{!status ? status === null ? tr("无法读取分类状态") : tr("正在读取分类状态…") :
          running ? tr("正在整理应用，完成后会自动更新") :
          !status.total_apps ? tr("暂无应用记录") :
          <>{status.queue_len ? <><b>{status.queue_len}</b> {tr("个待分类")}</> : tr("所有应用已归类")}
            <span>·</span><b>{status.manual_count}</b> {tr("个手动指定")}</>}
        </p>
      </div>
      {status === null ? (
        <button className="pref-button" onClick={onRetry}><RefreshCw size={15} />{tr("重试")}</button>
      ) : (
        <>
          {status?.undo && (
            <button className="pref-link cat-batch-undo" disabled={running || disabled} onClick={onUndo}
              aria-label={tr("撤销本次分类，恢复 {0} 个应用", status.undo.affected)}>
              <Undo2 size={15} />{tr("撤销")}<span>{tr("上次分类")}</span> ({status.undo.affected})
            </button>
          )}
          {setup && !running ? (
            <button className="pref-button" onClick={() => setup.general
              ? actions.setSettingsSub(null) : actions.navigate({ page: "ai" })}>
              {setup.general ? tr("前往设置") : tr("配置 AI")}<ArrowRight size={15} />
            </button>
          ) : <>
            <div className="cat-scope" ref={root}
              onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
              onKeyDown={e => {
                if (e.key === "Escape" && open) return dismiss();
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                e.preventDefault();
                if (!open) return setOpen(true);
                const opts = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
                const i = opts.indexOf(e.target as HTMLButtonElement);
                opts[(i + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length]?.focus();
              }}>
              <button ref={toggle} className="pref-button" aria-haspopup="menu" aria-expanded={open}
                disabled={running || !status} aria-label={tr("分类范围，{0}", choice.label)} onClick={() => setOpen(!open)}>
                {choice.label}<ChevronDown size={14} />
              </button>
              {open && (
                <div role="menu" aria-label={tr("分类范围")} className="cat-scope-menu">
                  {scopes.map(o => (
                    <button key={o.id} role="menuitemradio" tabIndex={-1} aria-checked={scope === o.id}
                      onClick={() => { setScope(o.id); dismiss(); }}>
                      <Check size={15} /><span><b>{o.label}</b><small>{o.hint}</small></span>{counts?.[o.id]}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button className="pref-button cat-run" data-action="primary" disabled={disabled || running || !counts?.[scope]}
              onClick={() => scope === "all_override" ? setConfirm(true) : onRun(scope)}>
              {running ? <Loader2 size={16} className="is-spin" /> : <Sparkles size={16} />}
              {running ? tr("分类中…") : tr("开始分类")}
            </button>
          </>}
        </>
      )}
      {message && <div className="cat-message" role="status">
        <span>{message}</span><button className="pref-icon" aria-label={tr("关闭分类结果")} onClick={onDismiss}><X size={15} /></button>
      </div>}
      {confirm && status && <SettingsDialog title={tr("覆盖手动分类")} icon={AlertTriangle} confirm={tr("确认覆盖")}
        onConfirm={() => { setConfirm(false); onRun("all_override"); }} onCancel={() => setConfirm(false)}>
        <p>{tr("将重新分类全部")} <b>{status.total_apps}</b> {tr("个应用。AI 结果会覆盖其中")} <b>{status.manual_count}</b> {tr("条手动指定的分类。")}</p>
        <p>{tr("完成后可以撤销本次分类，还原手动指定的结果。")}</p>
      </SettingsDialog>}
    </section>
  );
}

function SortingCat() {
  return (
    <svg className="cat-sorter" viewBox="0 0 156 96" aria-hidden>
      <ellipse cx="77" cy="86" rx="60" ry="5" fill="var(--color-accent)" opacity=".14" />
      <g fill="var(--color-accent)" className="cat-stars">
        <path d="M23 16Q24 24 31 25Q24 26 23 34Q22 26 15 25Q22 24 23 16M129 24Q130 30 135 31Q130 32 129 38Q128 32 123 31Q128 30 129 24" />
        <circle cx="116" cy="14" r="2.5" /><circle cx="12" cy="51" r="2" />
      </g>
      <g stroke="#503756" strokeWidth="2" fill="#fbeed7" strokeLinecap="round" strokeLinejoin="round">
        <path className="cat-tail" d="M110 70Q129 76 132 55C134 43 148 49 145 61Q139 87 108 81Z" />
        <path d="M31 77L25 41Q24 36 30 36H51L60 44H119Q125 44 124 50L119 78Z" fill="#9484e5" />
        <g className="cat-paper" transform="rotate(13 99 43)">
          <rect x="84" y="26" width="32" height="42" rx="3" fill="#fff" />
          <path d="M92 34H108M92 40H103" stroke="#b7adee" />
        </g>
        <g className="cat-sorter-head">
          <g transform="translate(69 36) rotate(-6) scale(.33)">
            <SnoopCatFace gaze="downRight" outline="#503756" outlineWidth={6} />
            <path d="M-82 19l-21-5m21 17-19 5M82 19l21-5M82 31l19 5" strokeWidth={5} />
            <path d="M-67 33h14M53 33h14" strokeWidth={10} stroke="#f9af9f" />
          </g>
        </g>
        <path d="M32 81L25 57Q24 52 29 52H117Q123 52 122 58L117 81Q116 86 110 86H39Q33 86 32 81Z" fill="#a99af4" />
        <path d="M31 56H116" fill="none" stroke="#dfd6fd" />
        <rect x="61" y="65" width="27" height="10" rx="3" fill="#fff" strokeWidth="1.6" />
        <path d="M68 70H81" stroke="#9484e5" />
        {[50, 89].map(x => <g key={x} transform={`translate(${x} 53)`}>
          <path d="M-8 1C-8-11 8-11 8 1C8 9-8 9-8 1Z" />
          <path d="M-2 6V3M2 6V3" strokeWidth="1.25" />
        </g>)}
      </g>
    </svg>
  );
}
