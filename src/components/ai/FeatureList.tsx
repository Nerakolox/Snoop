import { tr } from "../../i18n";
import { useState, type ReactNode } from "react";
import {
  BellDot, Cat, ChartNoAxesCombined, ChevronDown, ChevronRight, FileText, FolderOpen,
  LockKeyhole, MessageCircleMore, Sparkles, type LucideIcon,
} from "lucide-react";
import type { AiConfig, FeatureDecl } from "../../ai/types";
import { NOTICE_RULES, readDisabledNoticeRules, writeDisabledNoticeRules, type NoticeRuleId } from "../../ai/notice";
import Tooltip from "../shared/Tooltip";
import { allowed, enabled } from "./access";

const icons: Record<string, LucideIcon> = {
  "ai.app-classify": FolderOpen,
  "ai.nl-query": MessageCircleMore,
  "ai.cat-quip": Cat,
  "ai.insights-explain": ChartNoAxesCombined,
  "ai.notice": BellDot,
};

export function Switch({ label, checked, toggle }: {
  label: string; checked: boolean; toggle: (value: boolean) => void;
}) {
  return <button type="button" className="ai-switch" aria-label={label} role="switch"
    aria-checked={checked} onClick={() => toggle(!checked)}><i /></button>;
}

interface Props {
  features: FeatureDecl[];
  config: AiConfig;
  persist: (change: Partial<AiConfig>) => void;
  openPrivacy: () => void;
}

function Subfeatures({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="ai-fold" inert={!open} data-open={open}
      onTransitionEnd={event => {
        if (open && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
          event.currentTarget.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      }}>
      <div><div className="ai-subfeatures">{children}</div></div>
    </div>
  );
}

export default function FeatureList({ features, config, persist, openPrivacy }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [disabled, setDisabled] = useState(readDisabledNoticeRules);
  const available = (f: FeatureDecl) => allowed(f, config.tier, config.window_titles_enabled);
  const active = (f: FeatureDecl) => available(f) && enabled(f, config);
  const reports = features.filter(f => f.id.endsWith("-report"));
  const others = features.filter(f => !reports.includes(f)).sort((a, b) => a.required_tier.localeCompare(b.required_tier));

  function toggleRule(id: NoticeRuleId, on: boolean) {
    const next = on ? disabled.filter(rule => rule !== id) : [...disabled, id];
    setDisabled(next);
    writeDisabledNoticeRules(next);
  }

  function row(f: FeatureDecl) {
    const Icon = icons[f.id] ?? Sparkles;
    return (
      <div className="ai-feature" key={f.id}>
        <div className="ai-feature-row">
          {!reports.includes(f) && <Icon className="ai-symbol" size={17} />}
          <Tooltip content={f.description}>
            <span tabIndex={0}>{f.label}</span>
          </Tooltip>
          {available(f) ? <Switch label={f.label} checked={enabled(f, config)} toggle={on =>
            persist({ enabled_features: { ...config.enabled_features, [f.id]: on } })} /> :
            <button className="ai-locked" aria-label={tr("{0}需要 {1}，查看隐私设置", f.label, f.required_tier)} onClick={openPrivacy}>
              <LockKeyhole size={12} />{tr("需要")} {f.required_tier}<ChevronRight size={13} />
            </button>}
        </div>
        {f.id === "ai.notice" && <Subfeatures open={active(f)}>
          {NOTICE_RULES.map(rule => <div key={rule.id} className="ai-feature-row">
            <Tooltip content={rule.description}><span tabIndex={0}>{rule.label}</span></Tooltip>
            <Switch label={rule.label} checked={!disabled.includes(rule.id)} toggle={on => toggleRule(rule.id, on)} />
          </div>)}
        </Subfeatures>}
      </div>
    );
  }

  return (
    <section className="ai-card ai-features">
      <div className="ai-title">
        <h2>{tr("功能开关")}</h2>
        <span aria-live="polite">{tr("已开启")} <b>{features.filter(active).length}</b> / {features.length}</span>
      </div>
      {!features.length && <p>{tr("暂无可配置的功能")}</p>}
      {others.map(row)}
      {!!reports.length && <div className="ai-feature">
        <button className="ai-feature-row ai-reports" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <FileText className="ai-symbol" size={17} />{tr("报告生成")}
          <span>{reports.filter(active).length} / {reports.length}</span>
          <ChevronDown size={15} />
        </button>
        <Subfeatures open={expanded}>{reports.map(row)}</Subfeatures>
      </div>}
    </section>
  );
}
