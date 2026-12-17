import { tr } from "../../i18n";
import { useEffect, useRef, useState } from "react";
import {
  Activity, Box, Check, CircleAlert, Eye, EyeOff, Globe2, KeyRound, Loader2,
  LockKeyhole, PlugZap, Settings2, Trash2,
} from "lucide-react";
import { setAiApiKey, testAiConnection } from "../../ai/client";
import type { AiConfig, AiConfigView, FeatureDecl, TestResult } from "../../ai/types";
import Tooltip from "../shared/Tooltip";
import FeatureList from "./FeatureList";
import PrivacyScene from "./PrivacyScene";

const presets = {
  OpenAI: { url: "https://api.openai.com/v1", example: "gpt-4o-mini" },
  DeepSeek: { url: "https://api.deepseek.com", example: "deepseek-chat" },
};
type Provider = keyof typeof presets | "custom";

function providerOf(url: string): Provider {
  const address = url.trim().replace(/\/+$/, "");
  if (!address || address === presets.OpenAI.url) return "OpenAI";
  if (address === presets.DeepSeek.url || address === presets.DeepSeek.url + "/v1") return "DeepSeek";
  return "custom";
}

function originOf(address: string) {
  try {
    const url = new URL(address.trim() || presets.OpenAI.url);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.origin;
  } catch { /* 输入中的不完整地址 */ }
  return null;
}

function ProviderMark({ name }: { name: Provider }) {
  if (name === "custom") return <Settings2 size={19} />;
  return name === "OpenAI" ? (
    <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round">
      {[0, 60, 120, 180, 240, 300].map(a =>
        <path key={a} transform={`rotate(${a} 12 12)`} d="M9 13.73V7.1l6.2-3.57a5.3 5.3 0 0 1 7.04 7.5" />)}
    </svg>
  ) : (
    <svg viewBox="0 0 26 22" width="23" height="20" aria-hidden fill="#437df4">
      <path d="M1 8Q5 3 10 6L16 11Q19 14 21 10Q17 9 18 4Q20 6 22 6Q23 3 26 3Q26 8 23 10C22 19 13 22 6 17Q2 14 1 8Z" />
      <path d="M3 8Q8 6 11 12T18 17Q8 20 3 8Z" fill="white"/>
      <circle cx="8" cy="10.5" r="1" />
    </svg>
  );
}

interface Props {
  config: AiConfigView;
  features: FeatureDecl[];
  active: boolean;
  persist: (patch: Partial<AiConfig>) => void;
  onKeyChange: (hasKey: boolean, newUrl?: string) => void;
  waitForSave: () => Promise<boolean>;
  onTest: () => void;
  openPrivacy: () => void;
}

export default function AISettings({ config, features, active, persist, onKeyChange, waitForSave, onTest, openPrivacy }: Props) {
  const [address, setAddress] = useState(config.base_url);
  const [custom, setCustom] = useState(false);
  const [model, setModel] = useState(config.model);
  const [key, setKey] = useState("");
  const [reveal, setReveal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [keyError, setKeyError] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult>();
  const urlInput = useRef<HTMLInputElement>(null);
  const modelInput = useRef<HTMLInputElement>(null);
  const provider = custom ? "custom" : providerOf(address);
  const example = provider !== "custom" ? presets[provider].example : "";
  const busy = testing || saving;
  const invalid = !originOf(address);
  // 不把当前服务的系统密钥随预设或手输地址带到另一个服务。
  const changedHost = !invalid && config.has_key && originOf(address) !== originOf(config.base_url);

  useEffect(() => {
    if (!active) {
      setReveal(false);
      setClearing(false);
    }
  }, [active]);

  function commit() {
    if (invalid || changedHost) return;
    const base_url = address.trim();
    if (config.base_url !== base_url || config.model !== model.trim()) persist({ base_url, model: model.trim() });
  }

  function changeAddress(value: string) {
    setCustom(false);
    setResult(undefined);
    setClearing(false);
    setAddress(value);
    if (originOf(value) !== originOf(address)) {
      setKey("");
      setReveal(false);
    }
  }

  function choose(name: Provider) {
    if (name === "custom") {
      setCustom(true);
      urlInput.current?.select();
      return;
    }
    setCustom(false);
    const url = presets[name].url;
    if (url !== address) {
      changeAddress(url);
      if (!config.has_key || originOf(url) === originOf(config.base_url)) persist({ base_url: url });
    }
    modelInput.current?.select();
  }

  async function updateKey(value: string | null) {
    if (busy || value === "" || invalid || (changedHost && value)) return;
    setSaving(true);
    setKeyError(false);
    setResult(undefined);
    try {
      if (!(await waitForSave())) return;
      await setAiApiKey(value);
      onKeyChange(value !== null, changedHost ? address.trim() : undefined);
      setKey("");
      setReveal(false);
      setClearing(false);
    } catch {
      setKeyError(true);
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    if (busy) return;
    setTesting(true);
    setResult(undefined);
    try {
      if (!(await waitForSave())) return;
      const start = performance.now();
      const test = await testAiConnection();
      const elapsed = Math.round(performance.now() - start);
      setResult(test.ok ? { ok: true, message: tr("连接成功 · {0} ms", elapsed) } : test);
    } catch (e) {
      setResult({ ok: false, message: String(e) });
    } finally {
      setTesting(false);
      onTest();
    }
  }

  const canTest = config.has_key && !!model.trim() && !key.trim() && !invalid && !changedHost && !clearing;
  const ResultIcon = result ? (result.ok ? Check : CircleAlert) : Activity;
  return (
    <div className="ai-workspace">
      <section className="ai-card ai-form">
        <div className="ai-title">
          <h2>{tr("模型服务")}</h2>
          <span>{tr("兼容 OpenAI 接口")}</span>
        </div>
        <div className="ai-providers" role="group" aria-label={tr("服务地址预设")}>
          {(["OpenAI", "DeepSeek", "custom"] as const).map(name =>
            <button key={name} aria-pressed={provider === name} disabled={busy} onClick={() => choose(name)}>
              <ProviderMark name={name} />{name === "custom" ? tr("自定义") : name}
            </button>)}
        </div>
        <div className="ai-fields">
          <div className="ai-field">
            <label htmlFor="ai-url">{tr("服务地址")}</label>
            <div className="ai-control">
              <Globe2 size={17} />
              <input ref={urlInput} id="ai-url" autoComplete="off" spellCheck={false}
                value={address} placeholder={presets.OpenAI.url} disabled={busy}
                onChange={e => changeAddress(e.target.value)} onBlur={commit}
                onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
            </div>
            {(invalid || changedHost) && <div className="ai-alert" role="alert">
              {invalid ? tr("请输入完整的 HTTP 或 HTTPS 地址") : tr("新地址尚未启用，请先清除原服务的密钥。")}
              <button disabled={busy} onClick={() => changeAddress(config.base_url)}>{tr("恢复地址")}</button>
            </div>}
          </div>
          <div className="ai-field">
            <label htmlFor="ai-model">{tr("模型名称")}</label>
            {example && !model && <button className="ai-example" disabled={busy || changedHost || invalid}
              onClick={() => { setModel(example); persist({ model: example }); setResult(undefined); }}>
              {tr("填入示例")}
            </button>}
            <div className="ai-control">
              <Box size={17} />
              <input id="ai-model" ref={modelInput} value={model} placeholder={example || tr("输入服务商提供的模型 ID")}
                autoComplete="off" spellCheck={false} disabled={busy || changedHost || invalid}
                onChange={e => { setModel(e.target.value); setResult(undefined); }} onBlur={commit}
                onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
            </div>
          </div>
          <div className="ai-field">
            <label htmlFor="ai-key">API Key</label>
            {config.has_key && !clearing && <button className="ai-clear" disabled={busy || invalid}
              onClick={() => setClearing(true)}><Trash2 size={13} />{tr("清除密钥")}</button>}
            <div className="ai-control">
              <KeyRound size={17} />
              <input id="ai-key" type={reveal ? "text" : "password"} autoComplete="off" spellCheck={false}
                value={key} placeholder={config.has_key ? tr("已保存，输入新密钥可替换") : tr("输入 API Key")}
                disabled={busy || clearing || changedHost || invalid} onChange={e => {
                  setKey(e.target.value); setResult(undefined); setKeyError(false);
                }} onKeyDown={e => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void updateKey(key.trim());
                }} />
              <button aria-label={reveal ? tr("隐藏密钥") : tr("显示密钥")} className="ai-eye"
                disabled={!key || busy || clearing} onClick={() => setReveal(!reveal)}>
                {reveal ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
              {key.trim() && !clearing && <button className="ai-save" disabled={busy} onClick={() => updateKey(key.trim())}>
                {saving ? tr("保存中") : tr("保存")}
              </button>}
            </div>
            {clearing ? <div className="ai-alert" role="alert">
              {tr("确认删除已保存的密钥？")}
              <button disabled={busy || invalid} onClick={() => updateKey(null)}>{tr("确认清除")}</button>
              <button disabled={busy} onClick={() => setClearing(false)}>{tr("取消")}</button>
            </div> : <small><LockKeyhole size={13} />{tr("密钥由操作系统加密保存")}</small>}
            {keyError && <div className="ai-alert" role="alert">{tr("密钥更新失败，请重试")}</div>}
          </div>
        </div>
        <footer className="ai-diagnosis">
          <div role="status" data-ok={result?.ok}>
            <ResultIcon size={16} />
            <span>{testing ? tr("正在验证服务…") : result?.message ||
              (key.trim() ? tr("请先保存密钥") : !config.has_key && !model.trim() ? tr("填写模型和密钥后可测试") :
                !config.has_key ? tr("请先保存密钥") : !model.trim() ? tr("请填写模型名称") : tr("测试不含活动数据"))}</span>
          </div>
          <Tooltip content={tr("向服务发送一次 ping，不包含使用记录")}>
            <button className="ai-primary" disabled={busy || !canTest} onClick={runTest}>
              {testing ? <Loader2 size={16} className="ai-spin" /> : <PlugZap size={16} />}
              {testing ? tr("测试中") : tr("测试连接")}
            </button>
          </Tooltip>
        </footer>
      </section>
      <PrivacyScene config={config} open={openPrivacy} testing={testing} result={result}
        hiddenEyes={!!key && reveal} />
      <FeatureList features={features} config={config} persist={persist} openPrivacy={openPrivacy} />
    </div>
  );
}
