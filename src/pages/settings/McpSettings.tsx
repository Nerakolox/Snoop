import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown, Copy, KeyRound, LockKeyhole, Plus, RotateCw, Server, Trash2,
} from "lucide-react";
import SettingsDialog from "../../components/SettingsDialog";
import { useToast } from "../../components/shared/Toast";
import { getLocale, tr, type Message } from "../../i18n";
import {
  clearAudit, endpoint, scopes, snippets, status, update,
  type Change, type Client, type Lifetime, type Policy, type Scope, type Status,
} from "../../data/mcp";
import { Switch } from "./Controls";
import "../../styles/mcp.css";

const CLIENT_PREVIEW_LIMIT = 2;

const labels: Record<Scope, Message> = {
  "apps:read": "应用与分类统计",
  "timeline:read": "前台时间线",
  "input:read": "键鼠活动总量",
  "keys:read": "单键频次",
  "websites:read": "访问域名",
  "reports:read": "报告指标",
  "reports:narrative": "AI 复盘正文",
};
const sensitive = new Set<Scope>(["keys:read", "websites:read", "reports:narrative"]);

function ScopeList({ value, onChange, disabled, global }: {
  value: Scope[]; onChange: (next: Scope[]) => void; disabled: boolean; global?: Scope[];
}) {
  function toggle(scope: Scope) {
    const next = new Set(value);
    if (next.has(scope)) {
      next.delete(scope);
      if (scope === "reports:read") next.delete("reports:narrative");
    } else next.add(scope);
    onChange([...next]);
  }
  return <div className="mcp-scopes">
    {scopes.map(scope => {
      const blocked = scope === "reports:narrative" && !value.includes("reports:read");
      return <label key={scope} data-selected={value.includes(scope)} data-blocked={blocked}>
        <input type="checkbox" checked={value.includes(scope)} disabled={disabled || blocked} onChange={() => toggle(scope)} />
        <span>{tr(labels[scope])}<small>{scope}</small></span>
        {global && !global.includes(scope)
          ? <small>{tr("全局已关闭")}</small>
          : sensitive.has(scope) && <em><LockKeyhole size={11} />{tr("高敏感")}</em>}
      </label>;
    })}
  </div>;
}

type Dialog = { kind: "create" } | { kind: "edit" | "rotate" | "revoke"; client: Client } | { kind: "issued"; token: string };
type Apply = (change: Change) => Promise<void>;

function ClientDialog({ dialog, data, busy, apply, close, copy, error }: {
  dialog: Dialog; data: Status; busy: boolean; apply: Apply; close: () => void;
  copy: (value: string) => void; error: string;
}) {
  const client = "client" in dialog ? dialog.client : null;
  const [name, setName] = useState("");
  const [days, setDays] = useState<Lifetime>(30);
  const [grants, setGrants] = useState<Scope[]>(client?.scopes ??
    data.policy.global_scopes.filter(s => s === "apps:read" || s === "timeline:read"));
  if (dialog.kind === "issued") return (
    <SettingsDialog icon={KeyRound} title={tr("保存客户端密钥")} confirm={tr("已妥善保存")} onConfirm={close}>
      <p>{tr("密钥只显示一次。请将它保存到客户端的 SNOOP_MCP_TOKEN 环境变量。")}</p>
      <code className="mcp-secret">{dialog.token}</code>
      <button className="pref-button" data-action="primary" onClick={() => copy(dialog.token)}><Copy size={14} />{tr("复制密钥")}</button>
      <b>{tr("复制连接配置")}</b>
      <div className="mcp-actions">
        {Object.entries(snippets(data, dialog.token)).map(([label, text]) =>
          <button key={label} className="pref-button" onClick={() => copy(text)}><Copy size={13} />{label}</button>)}
      </div>
      <p>{tr("Claude Desktop 配置包含明文密钥，仅保存在本机。其他配置使用环境变量占位符。")}</p>
    </SettingsDialog>
  );
  const { kind } = dialog;
  const title = kind === "create" ? tr("添加客户端") : kind === "edit" ? tr("编辑权限")
    : kind === "rotate" ? tr("轮换密钥") : tr("吊销客户端");
  function submit() {
    if (kind === "create") void apply({ action: kind, name: name.trim(), days, scopes: grants });
    else if (client) {
      const { id, enabled } = client;
      if (kind === "edit") void apply({ action: kind, id, enabled, scopes: grants });
      else if (kind === "rotate") void apply({ action: kind, id, days });
      else void apply({ action: kind, id });
    }
  }
  return <SettingsDialog icon={KeyRound} title={title} confirm={kind === "edit" ? tr("保存权限") : title}
    onCancel={close} danger={kind === "revoke" || kind === "rotate"} busy={busy} onConfirm={submit}>
    {client && <b>{client.name} · {client.token_prefix}…</b>}
    {kind === "create" && <label>{tr("客户端名称")}
      <input data-initial-focus required value={name} maxLength={64} placeholder="Codex CLI" onChange={e => setName(e.target.value)} />
    </label>}
    {kind === "revoke" && <p>{tr("该客户端将立即失去访问权限。此操作无法撤销。")}</p>}
    {kind === "rotate" && <p>{tr("旧密钥将立即失效，请更新客户端配置。")}</p>}
    {(kind === "create" || kind === "rotate") && <label className="mcp-field">{tr("密钥有效期")}
      <select value={days ?? 0} onChange={e => setDays((Number(e.target.value) || null) as Lifetime)}>
        <option value={30}>{tr("{0} 天", 30)}</option><option value={90}>{tr("{0} 天", 90)}</option>
        {!data.policy.remote.enabled && <option value={0}>{tr("永不过期")}</option>}
      </select>
    </label>}
    {(kind === "create" || kind === "edit") && <>
      <p>{tr("客户端只能使用全局与此处共同勾选的权限。")}</p>
      <ScopeList value={grants} global={data.policy.global_scopes} disabled={busy} onChange={setGrants} />
    </>}
    {error && <p role="alert" className="mcp-error">{error}</p>}
  </SettingsDialog>;
}

function Remote({ policy, busy, save }: { policy: Policy; busy: boolean; save: (patch: Partial<Policy>) => void }) {
  const { remote } = policy;
  const [enabled, setEnabled] = useState(remote.enabled);
  const [hosts, setHosts] = useState(remote.allowed_hosts.join(", "));
  const [rpm, setRpm] = useState(String(remote.rate_limit_rpm));
  const allowed = [...new Set(hosts.split(/[,\s]+/).filter(Boolean))];
  return <details className="pref-browser-section mcp-details">
    <summary>
      {tr("远程安全模式")}
      <span>{remote.enabled ? tr("已开启") : tr("已关闭")}</span>
      <ChevronDown size={16} aria-hidden />
    </summary>
    <p className="pref-browser-note">{tr("服务只监听本机。跨设备请使用 Tailscale、SSH 隧道或 HTTPS 反向代理，保留原始 Host，切勿公开明文端口。")}</p>
    <p className="pref-browser-note">{tr("远程模式要求密钥有到期日。永久密钥会暂停生效，轮换后即可恢复。")}</p>
    <form className="mcp-actions mcp-remote-form" onSubmit={e => {
      e.preventDefault();
      save({ remote: { enabled, allowed_hosts: allowed, rate_limit_rpm: Number(rpm) } });
    }}>
      <Switch checked={enabled} label={tr("远程安全模式")} disabled={busy} onChange={setEnabled} />
      <label className="mcp-field mcp-hosts">{tr("允许的 Host")}
        <input required={enabled} value={hosts} placeholder="mcp.example.org, host:443" onChange={e => setHosts(e.target.value)} />
      </label>
      <label className="mcp-field">{tr("每分钟请求数")}
        <input required type="number" min={1} max={6000} value={rpm} onChange={e => setRpm(e.target.value)} />
      </label>
      <button className="pref-button" disabled={busy || (enabled && !allowed.length)}>{tr("保存远程设置")}</button>
    </form>
  </details>;
}

function stamp(ms: number | null) {
  return ms ? new Date(ms).toLocaleString(getLocale(), { dateStyle: "short", timeStyle: "short" }) : "—";
}

function clientState(client: Client, remoteEnabled: boolean): { key: "connected" | "offline" | "revoked"; label: string } {
  if (client.expires_at_ms && client.expires_at_ms <= Date.now()) {
    return { key: "revoked", label: tr("已过期") };
  }
  if (!client.enabled || (!client.expires_at_ms && remoteEnabled)) {
    return { key: "offline", label: tr("已暂停") };
  }
  return { key: "connected", label: tr("已启用") };
}

export default function McpSettings() {
  const [data, setData] = useState<Status>();
  const [port, setPort] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const [error, setError] = useState("");
  const [managingId, setManagingId] = useState<string | null>(null);
  const [showAllClients, setShowAllClients] = useState(false);
  const sequence = useRef(0);
  const toast = useToast();
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const info = await status();
      if (current === sequence.current) setData(info);
    } catch {
      if (current === sequence.current) setError(tr("无法读取 MCP 状态"));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => { window.clearInterval(timer); sequence.current++; };
  }, [refresh]);

  useEffect(() => {
    if (!managingId || !data) return;
    if (!data.clients.some(c => c.id === managingId && !c.revoked_at_ms)) {
      setManagingId(null);
    }
  }, [data, managingId]);

  function show(next?: Dialog) { setDialog(next); setError(""); }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); toast.show({ message: tr("已复制") }); }
    catch { toast.show({ message: tr("复制失败，请手动复制") }); }
  }
  async function apply(change: Change) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const token = await update(change);
      show(token ? { kind: "issued", token } : undefined);
      if (change.action === "configure" && change.policy.port !== data?.policy.port) setPort(undefined);
      await refresh();
    } catch (e) {
      setError(e === "address" ? tr("请检查端口、Host 和请求频率。") : e === "client" ? tr("请检查客户端名称或状态。") : tr("MCP 设置保存失败，请重试。"));
    } finally { setBusy(false); }
  }
  if (!data) return <section className="pref-card" aria-busy={!error}>{error || tr("正在读取 MCP 状态…")}</section>;
  const { policy, clients, running, audit } = data;
  const save = (patch: Partial<Policy>) => void apply({ action: "configure", policy: { ...policy, ...patch } });
  const active = clients.filter(c => !c.revoked_at_ms);
  const previewClients = active.filter((c, i) => i < CLIENT_PREVIEW_LIMIT || c.id === managingId);
  const visibleClients = showAllClients ? active : previewClients;
  const url = endpoint(policy.port);
  const alert = data.error === "conflict" ? tr("端口 {0} 已被占用。请修改端口，或释放后重试。", policy.port)
    : data.error === "bind" ? tr("无法监听该端口，请尝试其他端口。")
    : data.error ? tr("无法读写 mcp.json。服务已关闭，请检查文件和目录权限。") : "";
  const serviceStateKey = running ? "connected" : data.error ? "revoked" : "offline";
  const serviceStateText = running ? tr("运行中") : policy.enabled && !data.error ? tr("等待就绪") : tr("已关闭");
  const expanded = policy.enabled || Boolean(data.error);

  function renderClientList() {
    return <>
      {visibleClients.map(c => {
        const state = clientState(c, policy.remote.enabled);
        const isManaging = managingId === c.id;
        const effectiveCount = c.scopes.filter(s => policy.global_scopes.includes(s)).length;
        return <div className="pref-browser-source" key={c.id}>
          <div className="pref-row">
            <span className="pref-browser-icon" aria-hidden><KeyRound size={17} /></span>
            <div className="pref-copy">
              <div className="pref-browser-title-line">
                <h3>{c.name}</h3>
                <span className="pref-browser-sub"><code>{c.token_prefix}…</code></span>
                <span className="pref-browser-state" data-state={state.key}>{state.label}</span>
              </div>
              <p>
                {tr("{0} 项权限", effectiveCount)}
                {" · "}{c.expires_at_ms ? tr("到期 {0}", stamp(c.expires_at_ms)) : tr("永不过期")}
                {" · "}{tr("最近调用 {0}", stamp(c.last_used_at_ms))}
                {" · "}{tr("{0} 次请求", c.request_count)}
              </p>
            </div>
            <div className="pref-browser-actions">
              <button
                type="button"
                className="pref-button pref-browser-manage"
                aria-expanded={isManaging}
                aria-label={isManaging ? undefined : tr("管理客户端 {0}", c.name)}
                aria-controls={isManaging ? `mcp-client-${c.id}` : undefined}
                disabled={busy}
                onClick={() => setManagingId(isManaging ? null : c.id)}
              >
                {isManaging ? tr("收起") : tr("管理")}
                <ChevronDown size={15} aria-hidden />
              </button>
            </div>
          </div>
          {isManaging && (
            <div className="pref-browser-editor mcp-client-editor" id={`mcp-client-${c.id}`}>
              <div className="mcp-client-scopes">
                {c.scopes.map(s => (
                  <span key={s} className="mcp-tag" data-muted={!policy.global_scopes.includes(s)}>
                    {tr(labels[s])}
                  </span>
                ))}
                {c.last_tool && <span className="pref-browser-sub">· {c.last_tool}</span>}
              </div>
              <div className="pref-browser-actions pref-browser-source-actions">
                <button type="button" className="pref-button" disabled={busy} onClick={() => show({ kind: "edit", client: c })}>
                  {tr("编辑权限")}
                </button>
                <button type="button" className="pref-button" disabled={busy} onClick={() => show({ kind: "rotate", client: c })}>
                  <RotateCw size={13} aria-hidden />{tr("轮换密钥")}
                </button>
                <button type="button" className="pref-button" disabled={busy} onClick={() => apply({ action: "edit", id: c.id, scopes: c.scopes, enabled: !c.enabled })}>
                  {c.enabled ? tr("暂停") : tr("恢复")}
                </button>
                <button type="button" className="pref-button" data-action="delete" disabled={busy} onClick={() => show({ kind: "revoke", client: c })}>
                  {tr("吊销")}
                </button>
              </div>
            </div>
          )}
        </div>;
      })}
      {previewClients.length < active.length && (
        <button type="button" className="pref-link pref-browser-more" aria-expanded={showAllClients}
          onClick={() => setShowAllClients(all => !all)}>
          {showAllClients ? tr("收起") : tr("查看全部 {0} 个客户端", active.length)}
          <ChevronDown size={15} aria-hidden />
        </button>
      )}
    </>;
  }

  return <section className="pref-card pref-browser mcp" aria-labelledby="pref-mcp-title">
    <div className="pref-heading">
      <div className="pref-browser-heading-title">
        <h2 id="pref-mcp-title">{tr("MCP 服务")}</h2>
        <span role="status" className="pref-browser-state" data-state={serviceStateKey}>{serviceStateText}</span>
      </div>
      <div className="pref-browser-actions pref-browser-links">
        {policy.enabled && (
          <button type="button" className="pref-link" disabled={busy} onClick={() => show({ kind: "create" })}>
            <Plus size={15} aria-hidden />{tr("添加客户端")}
          </button>
        )}
        <Switch label={tr("MCP 服务")} checked={policy.enabled} disabled={busy || data.error === "config"} onChange={enabled => save({ enabled })} />
      </div>
    </div>
    <p>{tr("让授权客户端只读查询已保存的活动。使用云端 AI 时，客户端可能将结果发送给模型服务商。")}</p>
    {(alert || (!dialog && error)) && <p role="alert" className="mcp-error">{error || alert}</p>}

    {!expanded && active.length > 0 && (
      <details className="pref-browser-section mcp-details">
        <summary>
          {tr("客户端与密钥")}
          <span>{tr("{0} 个客户端", active.length)}</span>
          <ChevronDown size={16} aria-hidden />
        </summary>
        {renderClientList()}
      </details>
    )}

    {expanded && <>
      <form className="pref-row mcp-endpoint" onSubmit={e => { e.preventDefault(); save({ port: Number(port ?? policy.port) }); }}>
        <button type="button" onClick={() => copy(url)} className="mcp-url" title={tr("复制地址")}>
          <Server size={15} aria-hidden /><code>{url}</code><Copy size={13} aria-hidden />
        </button>
        <div className="mcp-actions">
          <label className="mcp-field">{tr("端口")}
            <input type="number" required min={1} max={65535} value={port ?? policy.port} onChange={e => setPort(e.target.value)} />
          </label>
          <button className="pref-button" disabled={busy || (!data.error && Number(port ?? policy.port) === policy.port)}>
            {data.error ? tr("重试") : tr("应用端口")}
          </button>
        </div>
      </form>

      {!active.length ? (
        <div className="pref-row mcp-empty">
          <p className="pref-browser-note">{tr("尚无客户端。为每个助手创建独立密钥，便于单独暂停或吊销。")}</p>
          <button type="button" className="pref-button" data-action="primary" disabled={busy} onClick={() => show({ kind: "create" })}>
            <Plus size={15} aria-hidden />{tr("添加客户端")}
          </button>
        </div>
      ) : renderClientList()}

      <details className="pref-browser-section mcp-details">
        <summary>
          {tr("全局隐私边界")}
          <span>{tr("已开放 {0} / {1} 项", policy.global_scopes.length, scopes.length)}</span>
          <ChevronDown size={16} aria-hidden />
        </summary>
        <p className="pref-browser-note">{tr("关闭权限会立即影响所有客户端。请仅向可信客户端开放高敏感数据。")}</p>
        <ScopeList value={policy.global_scopes} disabled={busy} onChange={global_scopes => save({ global_scopes })} />
      </details>

      <Remote policy={policy} busy={busy} save={save} />

      <details className="pref-browser-section mcp-details">
        <summary>
          {tr("最近调用")}
          <span>{audit.length} / 100</span>
          <ChevronDown size={16} aria-hidden />
        </summary>
        {!audit.length ? (
          <p className="pref-browser-note">{tr("暂无调用。仅在内存中保留最近 100 条摘要。")}</p>
        ) : <>
          <div className="mcp-log-toolbar">
            <button type="button" className="pref-link" onClick={() => clearAudit().then(refresh).catch(() => setError(tr("无法清空调用记录")))}>
              <Trash2 size={14} aria-hidden />{tr("清空记录")}
            </button>
          </div>
          <div className="mcp-log scroll-area"><table>
            <thead><tr><th>{tr("时间")}</th><th>{tr("客户端")}</th><th>{tr("方法或工具")}</th><th>{tr("查询范围")}</th><th>{tr("状态")}</th></tr></thead>
            <tbody>{audit.map((a, i) => <tr key={i}><td>{stamp(a.at_ms)}</td><td>{a.client}</td><td>{a.method}</td><td>{a.range ?? "—"}</td><td data-error={a.status >= 400}>{a.status}</td></tr>)}</tbody>
          </table></div>
        </>}
      </details>
    </>}

    {dialog && <ClientDialog key={dialog.kind} dialog={dialog} data={data} busy={busy} error={error} copy={copy} apply={apply} close={() => show()} />}
  </section>;
}
