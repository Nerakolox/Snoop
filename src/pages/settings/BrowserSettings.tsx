import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Globe, Link2Off, Trash2 } from "lucide-react";
import { getLocale, tr } from "../../i18n";
import { useToast } from "../../components/shared/Toast";
import SettingsDialog from "../../components/SettingsDialog";

interface BrowserSource {
  sourceId: string;
  connected: boolean;
  bindingActive: boolean;
  domain: string | null;
  startedAt: number | null;
  lastSyncAt: number | null;
  recordCount: number;
  conflictMs: number;
  rulesVersion: number;
  rulesAckedThrough: number;
}
interface Status {
  listening: boolean;
  pending: { connectionId: string; code: string }[];
  sources: BrowserSource[];
}
type Confirm = { kind: "revoke"; id: string } | { kind: "clear"; id: string | null };

export default function BrowserSettings() {
  const [status, setStatus] = useState<Status | null>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>();
  const toast = useToast();

  useEffect(() => {
    if (busy) return;
    let current = true;
    let timer: number;
    async function read() {
      if (document.hidden) return;
      try {
        const next = await invoke<Status | null>("browser_sync_status");
        if (!current) return;
        setStatus(next);
        setFailed(false);
        if (!next) return;
      } catch {
        if (!current) return;
        setFailed(true);
        setStatus(undefined);
      }
      timer = window.setTimeout(read, 2000);
    }
    const refresh = () => {
      window.clearTimeout(timer);
      if (!document.hidden) void read();
    };
    document.addEventListener("visibilitychange", refresh);
    void read();
    return () => {
      current = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [busy]);

  async function execute(command: string, args: Record<string, unknown>) {
    setConfirm(undefined);
    setBusy(true);
    try {
      await invoke(command, args);
    } catch {
      toast.show({ message: tr("操作未完成，请检查配对状态后重试。") });
    } finally { setBusy(false); }
  }
  if (!status && !failed) return null;
  return <section className="pref-card pref-browser">
    <div className="pref-heading">
      <h2>{tr("浏览器网站统计")}</h2>
      {!!status?.sources.length && <button type="button" className="pref-link" disabled={busy}
        onClick={() => setConfirm({ kind: "clear", id: null })}>{tr("清除全部网站记录")}</button>}
    </div>
    {failed || !status?.listening ? <p role="alert">{tr("浏览器连接服务暂不可用，请检查本机通信程序。")}</p> :
      <p>{tr("在插件设置中发起连接，核对配对码后允许。网站记录单独保存，不参与应用统计和主库导入、导出或清除。")}</p>}
    {status?.pending.map(pair => <div className="pref-row" key={pair.connectionId}>
      <div className="pref-copy">
        <h3>{tr("请核对插件中的配对码")}</h3>
        <strong className="pref-pair-code">{pair.code}</strong>
      </div>
      {[false, true].map(approved => <button key={String(approved)} disabled={busy} className="pref-button"
        data-action={approved ? "primary" : undefined}
        onClick={() => void execute("browser_sync_decide", { connectionId: pair.connectionId, approved })}>
        {approved ? tr("允许连接") : tr("拒绝连接")}
      </button>)}
    </div>)}
    {status?.sources.map(source => <div className="pref-row" key={source.sourceId}>
      <Globe aria-hidden size={18} />
      <div className="pref-copy">
        <h3>{tr("浏览器来源 {0}", source.sourceId.slice(0, 8))} · {source.connected ?
          tr("已连接") : source.bindingActive ? tr("离线") : tr("已断开")}</h3>
        {source.domain && source.startedAt !== null && <p className="pref-live-site">
          {tr("正在浏览 {0} · 始于 {1}", source.domain, new Date(source.startedAt).toLocaleTimeString(getLocale()))}
        </p>}
        <p>{tr("{0} 条网站记录", source.recordCount.toLocaleString(getLocale()))}
          {source.lastSyncAt !== null && ' · ' + tr("上次同步 {0}", new Date(source.lastSyncAt).toLocaleString(getLocale()))}
          {source.bindingActive && source.rulesAckedThrough !== source.rulesVersion && ' · ' + tr("等待插件确认规则")}
          {source.conflictMs > 0 && ' · ' + tr("已跳过 {0} 秒冲突时段", Math.ceil(source.conflictMs / 1000))}
        </p>
      </div>
      {source.bindingActive && <button className="pref-button" disabled={busy}
        onClick={() => setConfirm({ kind: "revoke", id: source.sourceId })}>
        <Link2Off size={15} />{tr("断开连接")}
      </button>}
      <button className="pref-button" data-action="delete" disabled={busy}
        onClick={() => setConfirm({ kind: "clear", id: source.sourceId })}>
        <Trash2 size={15} />{tr("清除")}
      </button>
    </div>)}
    {confirm && <SettingsDialog title={confirm.kind === "revoke" ? tr("断开浏览器连接？") :
      confirm.id ? tr("清除此来源的网站记录？") : tr("清除全部网站记录？")}
      confirm={confirm.kind === "clear" ? tr("清除") : tr("断开连接")} danger
      icon={confirm.kind === "clear" ? Trash2 : Link2Off} onCancel={() => setConfirm(undefined)}
      onConfirm={() => void execute(confirm.kind === "clear" ? "browser_sync_clear" : "browser_sync_revoke",
        { sourceId: confirm.id })}>
      {confirm.kind === "clear" ? tr("将删除桌面端的网站记录并解除对应连接，插件中的记录仍会保留。此操作无法撤销。")
        : tr("两端已有记录仍会保留。要继续同步，请重新配对。")}
    </SettingsDialog>}
  </section>;
}
