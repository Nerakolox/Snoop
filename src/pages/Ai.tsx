import { tr } from "../i18n";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { History, RefreshCw, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { getAiConfig, getAiFeatures, saveAiConfig } from "../ai/client";
import type { AiConfigView, FeatureDecl } from "../ai/types";
import PageShell from "../components/PageShell";
import AISettings from "../components/ai/AISettings";
import AIPrivacy from "../components/ai/AIPrivacy";
import AIAudit from "../components/ai/AIAudit";

const tabs = [
  { id: "service", get label() { return tr("服务与功能"); }, icon: SlidersHorizontal },
  { id: "privacy", get label() { return tr("隐私边界"); }, icon: ShieldCheck },
  { id: "log", get label() { return tr("调用记录"); }, icon: History },
] as const;
type Tab = typeof tabs[number]["id"];

export default function Ai() {
  const [tab, setTab] = useState<Tab>("service");
  const [config, setConfig] = useState<AiConfigView>();
  const latest = useRef<AiConfigView>(undefined);
  const [features, setFeatures] = useState<FeatureDecl[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saveError, setSaveError] = useState(false);
  const [auditRevision, setAuditRevision] = useState(0);
  const pending = useRef(Promise.resolve(true));
  const tablist = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    setLoadError(false);
    Promise.all([getAiConfig(), getAiFeatures()]).then(([cfg, list]) => {
      if (!current) return;
      latest.current = cfg;
      setConfig(cfg);
      setFeatures(list);
    }).catch(() => { if (current) setLoadError(true); });
    return () => { current = false; };
  }, [attempt]);

  // 连续编辑按提交顺序落库，连接测试也需要等最后一次失焦保存完成。
  function persist(patch: Partial<AiConfigView>) {
    if (!latest.current) return;
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setConfig(next);
    if ("has_key" in patch && !("base_url" in patch)) return;
    const { has_key: _hasKey, ...data } = next;
    const task = pending.current.then(() => saveAiConfig(data)).then(() => true, () => false);
    pending.current = task;
    void task.then(ok => {
      if (pending.current === task) setSaveError(!ok);
    });
  }

  function select(next: Tab, focus = false) {
    setTab(next);
    const bar = tablist.current;
    if (!bar) return;
    if (focus) bar.querySelector<HTMLButtonElement>(`#ai-tab-${next}`)?.focus({ preventScroll: true });
    const main = bar.closest(".app-main");
    if (main) main.scrollTop = 0;
  }

  function navigate(event: KeyboardEvent) {
    const index = tabs.findIndex(t => t.id === tab);
    const next = { Home: 0, End: tabs.length - 1, ArrowLeft: index - 1, ArrowRight: index + 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(tabs[(next + tabs.length) % tabs.length].id, true);
  }

  const ready = config?.has_key && config.model.trim();
  return (
    <PageShell className="ai-page" stickyHeader header={
      <div className="ai-header">
        <h1>{tr("AI 助手")}</h1>
        {config && <span className="ai-status" data-ready={!!ready}>
          <i />{ready ? config.model : tr("待配置")}
        </span>}
        <div className="ai-tabs" role="tablist" aria-label={tr("AI 助手")} ref={tablist} onKeyDown={navigate}>
          <i aria-hidden style={{ transform: `translateX(${tabs.findIndex(t => t.id === tab) * 100}%)` }} />
          {tabs.map(({ id, icon: Icon, label }) => (
            <button key={id} id={`ai-tab-${id}`} role="tab" aria-selected={tab === id}
              aria-controls={`ai-panel-${id}`} tabIndex={tab === id ? 0 : -1} onClick={() => select(id)}>
              <Icon size={15} />{label}
            </button>
          ))}
        </div>
      </div>
    }>
      {saveError && <div className="ai-message" role="alert">{tr("更改尚未保存")}
        <button onClick={() => persist({})}><RefreshCw size={14} />{tr("重试")}</button>
      </div>}
      {!config && tab !== "log" && (loadError ?
        <div className="ai-message" role="alert">{tr("无法读取 AI 配置")}
          <button onClick={() => setAttempt(n => n + 1)}><RefreshCw size={14} />{tr("重试")}</button>
        </div> : <div className="ai-skeleton" role="status" aria-label={tr("正在读取 AI 配置")}><i /><i /></div>
      )}
      {/* 服务表单常驻，切换分区时保留草稿和测试结果。 */}
      <div id="ai-panel-service" role="tabpanel" aria-labelledby="ai-tab-service" hidden={tab !== "service"}>
        {config && <AISettings config={config} features={features} active={tab === "service"}
          persist={persist} onKeyChange={(has_key, url) => persist(url == null ? { has_key } : { has_key, base_url: url })}
          waitForSave={() => pending.current} onTest={() => setAuditRevision(n => n + 1)}
          openPrivacy={() => select("privacy", true)} />}
      </div>
      <div id="ai-panel-privacy" role="tabpanel" aria-labelledby="ai-tab-privacy" hidden={tab !== "privacy"}>
        {config && tab === "privacy" && <AIPrivacy config={config} features={features} persist={persist}
          openService={() => select("service", true)} />}
      </div>
      <div id="ai-panel-log" role="tabpanel" aria-labelledby="ai-tab-log" hidden={tab !== "log"}>
        <AIAudit features={features} active={tab === "log"} revision={auditRevision} open={next => select(next, true)} />
      </div>
    </PageShell>
  );
}
