import { useState } from "react";
import { ArrowRight, ArrowUpRight, Check, Eye, EyeOff, Fingerprint, Laptop, LockKeyhole, PanelsTopLeft, ShieldCheck } from "lucide-react";
import type { AiConfig, FeatureDecl } from "../../ai/types";
import { allowed, ceiling, tiers } from "./access";
import { Switch } from "./FeatureList";

type Level = keyof typeof tiers;
const icons = { T0: Laptop, T1: Fingerprint, T2: PanelsTopLeft };

interface Props {
  config: AiConfig;
  features: FeatureDecl[];
  persist: (change: Partial<AiConfig>) => void;
  openService: () => void;
}

export default function AIPrivacy({ config, features, persist, openService }: Props) {
  const current = ceiling(config);
  const [preview, setPreview] = useState<Level>();
  const tier = preview ?? current;
  const local = tier === "T0";
  const titles = tier === "T2" && config.window_titles_enabled;
  const available = features.filter(feature => allowed(feature, tier, titles));
  const samples = [
    ["使用时长", "48 分钟", local ? null : "48 分钟"],
    ["应用名称", "Safari", local ? null : tier === "T1" ? "App A" : "Safari"],
    ["窗口标题", "旅行计划", titles ? "旅行计划" : null],
  ];

  return (
    <div className="ai-privacy">
      <section className="ai-card ai-permissions">
        <div className="ai-title"><h2>数据层级</h2><span>点击切换，立即生效</span></div>
        <div className="ai-levels" onMouseLeave={() => setPreview(undefined)}>
          {(Object.keys(tiers) as Level[]).map(id => {
            const Icon = icons[id];
            return (
              <button key={id} aria-pressed={id === current}
                onMouseEnter={() => setPreview(id)} onFocus={() => setPreview(id)}
                onBlur={() => setPreview(undefined)}
                onClick={() => { setPreview(undefined); if (current !== id) persist({ tier: id }); }}>
                <span><Icon size={22} /></span>
                <span><b>{id} · {tiers[id].name}</b>{tiers[id].detail}</span>
                <i>{id === current && <Check size={13} strokeWidth={3} />}</i>
              </button>
            );
          })}
        </div>
        <div className="ai-titles">
          <div>
            <b>窗口标题 · T3</b>
            <p>{config.window_titles_enabled ? "标题可能暴露文档名或浏览内容。" : "单独授权后，仅限需要标题的功能使用。"}
              {current !== "T2" && "需达到 T2 才会生效。"}</p>
          </div>
          <Switch label="窗口标题" checked={config.window_titles_enabled} toggle={on => persist({ window_titles_enabled: on })} />
        </div>
      </section>
      <section className="ai-card ai-preview">
        <div className="ai-title">
          <h2>发送预览</h2>
          <span><Eye size={15} />{tier === current ? `当前层级 ${tier}` : `预览 ${tier} · 未切换`}</span>
        </div>
        <div className="ai-samples">
          <div><span>示例数据</span><span>本机</span><ArrowRight size={15} /><span>允许发送</span></div>
          {samples.map(([name, input, output]) => (
            <div key={name}>
              <span>{name}</span><span>{input}</span><i />
              <strong key={tier + (output ?? "")} data-protected={!output}>
                {output || <><EyeOff size={14} />不发送</>}
              </strong>
            </div>
          ))}
        </div>
        <p><ShieldCheck size={16} />示例为授权上限，各功能按需使用。</p>
        <div className="ai-title">
          <h2>层级允许的功能</h2>
          <span>{available.length} / {features.length}</span>
        </div>
        <div className="ai-access">
          {features.map(f => {
            const unlocked = available.includes(f);
            const Icon = unlocked ? Check : LockKeyhole;
            return <span key={f.id} data-allowed={unlocked} aria-label={`${f.label}，${unlocked ? "允许" : "受限"}`}>
              <Icon size={13} />{f.label}
            </span>;
          })}
        </div>
        <button className="ai-text-link" onClick={openService}>管理功能开关<ArrowUpRight size={15} /></button>
      </section>
    </div>
  );
}
