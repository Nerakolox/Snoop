import { useEffect, useState } from "react";
import { Download, Globe, Link2Off, Pencil, Plus, Trash2, X } from "lucide-react";
import { getLocale, tr } from "../../i18n";
import { isWindowHidden, onWindowVisibilityChange } from "../../utils/windowVisibility";
import AppIcon from "../../components/AppIcon";
import SettingsDialog from "../../components/SettingsDialog";
import DatePicker from "../../components/shared/DatePicker";
import SiteIcon from "../../components/shared/SiteIcon";
import { useToast } from "../../components/shared/Toast";
import {
  clearBrowserRange,
  clearBrowserSync,
  decideBrowserSync,
  exportBrowserWebsites,
  fetchBrowserSyncStatus,
  revokeBrowserSync,
  setBrowserIgnoredDomains,
  updateBrowserSource,
  type BrowserAppOption,
  type BrowserFamily,
  type BrowserSourceStatus,
  type BrowserSyncStatus,
} from "../../data/browserFusion";
import { Choices } from "./Controls";

type Confirm =
  | { kind: "revoke"; id: string }
  | { kind: "clear"; id: string | null }
  | {
      kind: "clear-range";
      startMs: number;
      endMs: number;
      fromDate: string;
      toDate: string;
      sourceId: string | null;
      sourceLabel: string;
    };

type BusyAction = null | "generic" | "clear-range" | "export";

function familyDisplayName(family: BrowserFamily | null): string | null {
  if (family === "chrome") return "Chrome";
  if (family === "edge") return "Edge";
  return null;
}

function resolveBundleDisplayName(
  bundleId: string | null,
  browserApps: BrowserAppOption[],
): string | null {
  if (!bundleId) return null;
  const hit = browserApps.find(
    app => app.bundleId === bundleId || app.bundleId.toLowerCase() === bundleId.toLowerCase(),
  );
  if (hit) return hit.appName;
  const lower = bundleId.toLowerCase();
  if (lower === "com.google.chrome" || lower.endsWith("chrome.exe")) return "Google Chrome";
  if (lower === "com.microsoft.edgemac" || lower.endsWith("msedge.exe")) return "Microsoft Edge";
  return bundleId;
}

function resolveDetectedBrowserName(
  source: BrowserSourceStatus,
  browserApps: BrowserAppOption[],
): string | null {
  return (
    resolveBundleDisplayName(source.detectedBundleId, browserApps) ??
    familyDisplayName(source.detectedFamily)
  );
}

function resolveEffectiveBrowserName(
  source: BrowserSourceStatus,
  browserApps: BrowserAppOption[],
): string | null {
  return (
    resolveBundleDisplayName(source.manualBundleId, browserApps) ??
    resolveDetectedBrowserName(source, browserApps)
  );
}

function formatBrowserAppOption(app: BrowserAppOption, allApps: BrowserAppOption[]): string {
  const duplicateName = allApps.filter(other => other.appName === app.appName).length > 1;
  return duplicateName ? `${app.appName} (${app.bundleId})` : app.appName;
}

function sourceDisplayTitle(
  source: BrowserSourceStatus,
  browserApps: BrowserAppOption[],
): string {
  const label = source.label?.trim();
  if (label) return label;
  const shortId = source.sourceId.slice(0, 8);
  const browserName = resolveEffectiveBrowserName(source, browserApps);
  return browserName ? `${browserName} · ${shortId}` : tr("浏览器来源 {0}", shortId);
}

function sourceOptionTitle(
  source: BrowserSourceStatus,
  browserApps: BrowserAppOption[],
): string {
  const shortId = source.sourceId.slice(0, 8);
  const label = source.label?.trim();
  if (label) return `${label} (${shortId})`;
  const browserName = resolveEffectiveBrowserName(source, browserApps);
  return browserName ? `${browserName} · ${shortId}` : tr("浏览器来源 {0}", shortId);
}

function parseLocalDateStartMs(ymd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    return null;
  }
  return date.getTime();
}

function parseLocalDateEndExclusiveMs(ymd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const start = new Date(y, m - 1, d);
  if (start.getFullYear() !== y || start.getMonth() !== m - 1 || start.getDate() !== d) {
    return null;
  }
  return new Date(y, m - 1, d + 1).getTime();
}

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "";
}

export default function BrowserSettings() {
  const [status, setStatus] = useState<BrowserSyncStatus | null>();
  const [failed, setFailed] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [confirm, setConfirm] = useState<Confirm>();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [draftBundleId, setDraftBundleId] = useState("");

  const [domainInput, setDomainInput] = useState("");

  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [rangeSourceId, setRangeSourceId] = useState("");
  const [exportFormat, setExportFormat] = useState<"json" | "csv">("json");

  const toast = useToast();
  const busy = busyAction !== null;

  useEffect(() => {
    if (busy) return;
    let current = true;
    let reading = false;
    let timer: number;
    async function read() {
      if (reading || isWindowHidden()) return;
      reading = true;
      try {
        const next = await fetchBrowserSyncStatus();
        if (!current) return;
        setStatus(next);
        setFailed(false);
        if (!next) return;
      } catch {
        if (!current) return;
        setFailed(true);
        setStatus(undefined);
      } finally {
        reading = false;
      }
      if (!isWindowHidden()) timer = window.setTimeout(read, 2000);
    }
    const refresh = () => {
      window.clearTimeout(timer);
      if (!isWindowHidden()) void read();
    };
    const stopWatching = onWindowVisibilityChange(refresh);
    void read();
    return () => {
      current = false;
      window.clearTimeout(timer);
      stopWatching();
    };
  }, [busy]);

  useEffect(() => {
    const sources = status?.sources;
    if (!sources) return;
    if (editingId && !sources.some(source => source.sourceId === editingId)) {
      setEditingId(null);
    }
    if (rangeSourceId && !sources.some(source => source.sourceId === rangeSourceId)) {
      setRangeSourceId("");
    }
  }, [status?.sources, editingId, rangeSourceId]);

  const browserApps = status?.browserApps ?? [];
  const ignoredDomains = status?.ignoredDomains ?? [];
  const sources = status?.sources ?? [];
  const hasRecords = sources.some(source => source.recordCount > 0);
  const confirmSource =
    confirm && confirm.kind !== "clear-range"
      ? sources.find(source => source.sourceId === confirm.id)
      : undefined;
  const showIgnoreEditor = Boolean(
    status && (status.listening || sources.length > 0 || ignoredDomains.length > 0),
  );
  const showDataSection = Boolean(status && (sources.length > 0 || hasRecords));

  const rangeStartMs = fromDate ? parseLocalDateStartMs(fromDate) : null;
  const rangeEndMs = toDate ? parseLocalDateEndExclusiveMs(toDate) : null;
  const clearRangeReady =
    rangeStartMs !== null && rangeEndMs !== null && rangeStartMs < rangeEndMs;
  const exportRangeValid =
    (!fromDate || rangeStartMs !== null) &&
    (!toDate || rangeEndMs !== null) &&
    (rangeStartMs === null || rangeEndMs === null || rangeStartMs < rangeEndMs);

  const selectedSource = rangeSourceId
    ? sources.find(source => source.sourceId === rangeSourceId) ?? null
    : null;
  const selectedSourceLabel = selectedSource
    ? sourceDisplayTitle(selectedSource, browserApps)
    : tr("全部来源");

  const activeDateLabel =
    fromDate && toDate
      ? `${fromDate} – ${toDate}`
      : fromDate
        ? `${fromDate} –`
        : toDate
          ? `– ${toDate}`
          : null;

  function toggleEdit(source: BrowserSourceStatus) {
    if (editingId === source.sourceId) {
      setEditingId(null);
      return;
    }
    setEditingId(source.sourceId);
    setDraftLabel(source.label ?? "");
    setDraftBundleId(source.manualBundleId ?? "");
  }

  async function handleDecide(connectionId: string, approved: boolean) {
    setBusyAction("generic");
    try {
      await decideBrowserSync(connectionId, approved);
    } catch {
      toast.show({ message: tr("操作未完成，请检查配对状态后重试。") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConfirmSourceAction(action: Extract<Confirm, { kind: "revoke" | "clear" }>) {
    setConfirm(undefined);
    setBusyAction("generic");
    try {
      if (action.kind === "clear") {
        await clearBrowserSync(action.id);
        if (action.id === null || action.id === editingId) setEditingId(null);
        if (action.id === null || action.id === rangeSourceId) setRangeSourceId("");
      } else {
        await revokeBrowserSync(action.id);
      }
    } catch {
      toast.show({ message: tr("操作未完成，请检查配对状态后重试。") });
    } finally {
      setBusyAction(null);
    }
  }

  async function saveSourceEdit(source: BrowserSourceStatus) {
    const nextLabel = draftLabel.trim() || null;
    const nextManual = draftBundleId || null;
    setBusyAction("generic");
    try {
      await updateBrowserSource(source.sourceId, {
        label: nextLabel,
        manualBundleId: nextManual,
      });
      setEditingId(null);
      toast.show({ message: tr("已更新浏览器来源设置") });
    } catch {
      toast.show({ message: tr("保存来源设置失败，请重试") });
    } finally {
      setBusyAction(null);
    }
  }

  async function addIgnoredDomain() {
    if (!status || busy) return;
    const raw = domainInput.trim();
    if (!raw) return;
    if (ignoredDomains.includes(raw.toLowerCase())) {
      toast.show({ message: tr("该域名规则已在忽略名单中") });
      return;
    }
    setBusyAction("generic");
    try {
      const saved = await setBrowserIgnoredDomains([...ignoredDomains, raw]);
      setStatus(prev => (prev ? { ...prev, ignoredDomains: saved } : prev));
      setDomainInput("");
      toast.show({ message: tr("已添加网站忽略规则") });
    } catch (error) {
      const msg = errorMessage(error);
      if (msg.startsWith("无效的域名规则：")) {
        toast.show({ message: tr("无效的域名规则：{0}", raw) });
      } else if (msg.startsWith("忽略域名规则不能超过")) {
        toast.show({ message: tr("忽略域名规则数量已达上限") });
      } else if (msg.startsWith("忽略域名规则总长度")) {
        toast.show({ message: tr("忽略名单过长，请减少规则或缩短域名") });
      } else {
        toast.show({ message: tr("更新网站忽略名单失败，请重试") });
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function removeIgnoredDomain(rule: string) {
    if (!status || busy) return;
    setBusyAction("generic");
    try {
      const saved = await setBrowserIgnoredDomains(ignoredDomains.filter(item => item !== rule));
      setStatus(prev => (prev ? { ...prev, ignoredDomains: saved } : prev));
      toast.show({ message: tr("已移除网站忽略规则") });
    } catch {
      toast.show({ message: tr("更新网站忽略名单失败，请重试") });
    } finally {
      setBusyAction(null);
    }
  }

  function handleFromDateChange(next: string) {
    if (busy) return;
    setFromDate(next);
    if (toDate && next > toDate) setToDate(next);
  }

  function handleToDateChange(next: string) {
    if (busy) return;
    setToDate(next);
    if (fromDate && next < fromDate) setFromDate(next);
  }

  function openClearRangeDialog() {
    if (!clearRangeReady || rangeStartMs === null || rangeEndMs === null) return;
    setConfirm({
      kind: "clear-range",
      startMs: rangeStartMs,
      endMs: rangeEndMs,
      fromDate,
      toDate,
      sourceId: rangeSourceId || null,
      sourceLabel: selectedSourceLabel,
    });
  }

  async function handleClearRange(target: Extract<Confirm, { kind: "clear-range" }>) {
    setConfirm(undefined);
    setBusyAction("clear-range");
    try {
      const result = await clearBrowserRange(target.startMs, target.endMs, target.sourceId);
      if (result.deletedRecords === 0 && result.trimmedRecords === 0) {
        toast.show({ message: tr("所选日期范围内没有可清除的网站记录") });
      } else if (result.trimmedRecords === 0) {
        toast.show({
          message: tr("已删除 {0} 条网站记录", result.deletedRecords.toLocaleString(getLocale())),
        });
      } else if (result.deletedRecords === 0) {
        toast.show({
          message: tr("已裁剪 {0} 条网站记录", result.trimmedRecords.toLocaleString(getLocale())),
        });
      } else {
        toast.show({
          message: tr(
            "已删除 {0} 条、裁剪 {1} 条网站记录",
            result.deletedRecords.toLocaleString(getLocale()),
            result.trimmedRecords.toLocaleString(getLocale()),
          ),
        });
      }
    } catch {
      toast.show({ message: tr("清除数据失败，请重试") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExport() {
    if (!exportRangeValid || busy) return;
    setBusyAction("export");
    try {
      const savedPath = await exportBrowserWebsites(
        exportFormat,
        rangeStartMs,
        rangeEndMs,
        rangeSourceId || null,
      );
      if (savedPath) {
        toast.show({ message: tr("已保存：{0}", savedPath) });
      }
    } catch {
      toast.show({ message: tr("导出失败，请检查保存位置后重试") });
    } finally {
      setBusyAction(null);
    }
  }

  if (!status && !failed) return null;

  return (
    <section className="pref-card pref-browser">
      <div className="pref-heading">
        <h2>{tr("浏览器网站统计")}</h2>
        {!!sources.length && (
          <button
            type="button"
            className="pref-link"
            disabled={busy}
            onClick={() => setConfirm({ kind: "clear", id: null })}
          >
            {tr("清除全部网站记录")}
          </button>
        )}
      </div>

      {failed || !status?.listening ? (
        <p role="alert">{tr("浏览器连接服务暂不可用，请检查本机通信程序。")}</p>
      ) : (
        <p>
          {tr("在插件设置中发起连接，核对配对码后允许。网站记录单独保存，不参与应用统计和主库导入、导出或清除。")}
        </p>
      )}

      {status?.pending.map(pair => (
        <div className="pref-row" key={pair.connectionId}>
          <div className="pref-copy">
            <h3>{tr("请核对插件中的配对码")}</h3>
            <strong className="pref-pair-code">{pair.code}</strong>
          </div>
          <div className="pref-browser-actions">
            {[false, true].map(approved => (
              <button
                key={String(approved)}
                type="button"
                disabled={busy}
                className="pref-button"
                data-action={approved ? "primary" : undefined}
                onClick={() => void handleDecide(pair.connectionId, approved)}
              >
                {approved ? tr("允许连接") : tr("拒绝连接")}
              </button>
            ))}
          </div>
        </div>
      ))}

      {sources.map(source => {
        const shortId = source.sourceId.slice(0, 8);
        const detectedName = resolveDetectedBrowserName(source, browserApps);
        const effectiveName = resolveEffectiveBrowserName(source, browserApps);
        const effectiveBundleId = source.manualBundleId ?? source.detectedBundleId;
        const customLabel = source.label?.trim() || null;
        const title = sourceDisplayTitle(source, browserApps);
        const stateKey = source.connected
          ? "connected"
          : source.bindingActive
            ? "offline"
            : "revoked";
        const stateText = source.connected
          ? tr("已连接")
          : source.bindingActive
            ? tr("离线")
            : tr("已断开");
        const sameBrowserOnline = sources.some(
          other =>
            other.connected &&
            other.sourceId !== source.sourceId &&
            effectiveName !== null &&
            resolveEffectiveBrowserName(other, browserApps) === effectiveName,
        );
        const stateHint = source.connected
          ? null
          : !source.bindingActive
            ? tr("已解除配对，不再接收新记录。旧记录会保留到你清除为止。")
            : sameBrowserOnline
              ? tr("同一浏览器已有另一个来源在线。这条可能是重装插件前留下的，也可能是另一个配置文件。")
              : tr("连不上这个浏览器。打开浏览器后会自动重连。");
        const isEditing = editingId === source.sourceId;
        const nextLabel = draftLabel.trim() || null;
        const nextManual = draftBundleId || null;
        const sourceDirty =
          isEditing &&
          (nextLabel !== (source.label?.trim() || null) ||
            nextManual !== (source.manualBundleId || null));
        const hasMissingManual =
          !!source.manualBundleId &&
          !browserApps.some(app => app.bundleId === source.manualBundleId);

        return (
          <div className="pref-browser-source" key={source.sourceId}>
            <div className="pref-row">
              <span className="pref-browser-icon" aria-hidden>
                {effectiveBundleId ? (
                  <AppIcon
                    bundleId={effectiveBundleId}
                    appName={effectiveName ?? effectiveBundleId}
                    size={22}
                  />
                ) : (
                  <Globe size={18} />
                )}
              </span>
              <div className="pref-copy">
                <div className="pref-browser-title-line">
                  <h3>{title}</h3>
                  <span className="pref-browser-state" data-state={stateKey}>
                    {stateText}
                  </span>
                  {source.manualBundleId && (
                    <span className="pref-browser-tag">{tr("手动指定")}</span>
                  )}
                </div>
                {customLabel && (
                  <p className="pref-browser-sub">
                    {effectiveName
                      ? `${effectiveName} · ${shortId}`
                      : tr("浏览器来源 {0}", shortId)}
                  </p>
                )}
                {stateHint && <p className="pref-browser-sub">{stateHint}</p>}
                {source.domain && source.startedAt !== null && (
                  <p
                    className="pref-live-site"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      marginTop: 4,
                      fontWeight: 500,
                    }}
                  >
                    <SiteIcon domain={source.domain} size={14} />
                    <span style={{ minWidth: 0 }} title={source.domain}>
                      {tr(
                        "正在浏览 {0} · 始于 {1}",
                        source.domain,
                        new Date(source.startedAt).toLocaleTimeString(getLocale()),
                      )}
                    </span>
                  </p>
                )}
                <p>
                  {tr("{0} 条网站记录", source.recordCount.toLocaleString(getLocale()))}
                  {source.lastSyncAt !== null &&
                    " · " +
                      tr("上次同步 {0}", new Date(source.lastSyncAt).toLocaleString(getLocale()))}
                  {source.bindingActive &&
                    source.rulesAckedThrough !== source.rulesVersion &&
                    " · " + tr("等待插件确认规则")}
                  {source.conflictMs > 0 &&
                    " · " + tr("已跳过 {0} 秒冲突时段", Math.ceil(source.conflictMs / 1000))}
                </p>
              </div>
              <div className="pref-browser-actions">
                <button
                  type="button"
                  className="pref-button"
                  aria-expanded={isEditing}
                  disabled={busy}
                  onClick={() => toggleEdit(source)}
                >
                  <Pencil size={15} aria-hidden />
                  {isEditing ? tr("收起") : tr("编辑")}
                </button>
                {source.bindingActive && (
                  <button
                    type="button"
                    className="pref-button"
                    disabled={busy}
                    onClick={() => setConfirm({ kind: "revoke", id: source.sourceId })}
                  >
                    <Link2Off size={15} aria-hidden />
                    {tr("断开连接")}
                  </button>
                )}
                <button
                  type="button"
                  className="pref-button"
                  data-action="delete"
                  disabled={busy}
                  onClick={() => setConfirm({ kind: "clear", id: source.sourceId })}
                >
                  <Trash2 size={15} aria-hidden />
                  {tr("清除")}
                </button>
              </div>
            </div>

            {isEditing && (
              <div className="pref-browser-editor">
                <div className="pref-browser-field">
                  <label htmlFor={`browser-label-${source.sourceId}`}>{tr("来源名称")}</label>
                  <input
                    id={`browser-label-${source.sourceId}`}
                    type="text"
                    className="pref-browser-input"
                    maxLength={64}
                    placeholder={tr("如：工作配置")}
                    value={draftLabel}
                    disabled={busy}
                    onChange={e => setDraftLabel(e.target.value)}
                    onKeyDown={e => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape") setEditingId(null);
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (sourceDirty) void saveSourceEdit(source);
                      }
                    }}
                  />
                </div>
                <div className="pref-browser-field">
                  <label htmlFor={`browser-app-${source.sourceId}`}>{tr("归属浏览器")}</label>
                  <select
                    id={`browser-app-${source.sourceId}`}
                    className="pref-browser-select"
                    value={draftBundleId}
                    disabled={busy}
                    onChange={e => setDraftBundleId(e.target.value)}
                  >
                    <option value="">
                      {detectedName ? tr("自动识别（{0}）", detectedName) : tr("自动识别")}
                    </option>
                    {browserApps.map(app => (
                      <option key={app.bundleId} value={app.bundleId}>
                        {formatBrowserAppOption(app, browserApps)}
                      </option>
                    ))}
                    {hasMissingManual && source.manualBundleId && (
                      <option value={source.manualBundleId}>
                        {resolveBundleDisplayName(source.manualBundleId, browserApps) ??
                          source.manualBundleId}
                      </option>
                    )}
                  </select>
                </div>
                <div className="pref-browser-editor-actions">
                  <button
                    type="button"
                    className="pref-button"
                    disabled={busy}
                    onClick={() => setEditingId(null)}
                  >
                    {tr("取消")}
                  </button>
                  <button
                    type="button"
                    className="pref-button"
                    data-action="primary"
                    disabled={busy || !sourceDirty}
                    onClick={() => void saveSourceEdit(source)}
                  >
                    {tr("保存")}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {showIgnoreEditor && (
        <div className="pref-browser-section">
          <div className="pref-heading">
            <h3>{tr("网站忽略名单")}</h3>
            <span>{tr("{0} 条规则", ignoredDomains.length.toLocaleString(getLocale()))}</span>
          </div>
          <p className="pref-browser-note">
            {tr("输入 docs.example.com 仅忽略该主机，输入 *.example.com 同时忽略根域名及子域名。桌面规则只会进一步收紧插件采集范围。")}
          </p>
          <div className="pref-browser-rule-form">
            <input
              type="text"
              className="pref-browser-input"
              aria-label={tr("添加忽略域名规则")}
              placeholder={tr("例如 docs.example.com 或 *.example.com")}
              autoComplete="off"
              spellCheck={false}
              value={domainInput}
              disabled={busy}
              onChange={e => setDomainInput(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void addIgnoredDomain();
                }
              }}
            />
            <button
              type="button"
              className="pref-button"
              data-action="primary"
              disabled={busy || !domainInput.trim()}
              onClick={() => void addIgnoredDomain()}
            >
              <Plus size={15} aria-hidden />
              {tr("添加")}
            </button>
          </div>
          {ignoredDomains.length > 0 ? (
            <ul className="pref-browser-chips scroll-area" aria-label={tr("网站忽略名单")}>
              {ignoredDomains.map(rule => (
                <li key={rule} className="pref-browser-chip">
                  <span title={rule}>{rule}</span>
                  <button
                    type="button"
                    className="pref-browser-chip-remove"
                    aria-label={tr("移除 ") + rule}
                    disabled={busy}
                    onClick={() => void removeIgnoredDomain(rule)}
                  >
                    <X size={13} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="pref-browser-empty">{tr("暂无忽略域名规则")}</p>
          )}
        </div>
      )}

      {showDataSection && (
        <div className="pref-browser-section pref-browser-data">
          <div className="pref-heading">
            <h3>{tr("网站记录管理")}</h3>
            {(fromDate || toDate || rangeSourceId) && (
              <button
                type="button"
                className="pref-link"
                disabled={busy}
                onClick={() => {
                  setFromDate("");
                  setToDate("");
                  setRangeSourceId("");
                }}
              >
                {tr("重置筛选")}
              </button>
            )}
          </div>

          <div className="pref-browser-filters" inert={busy}>
            <div className="pref-browser-filter-group">
              <label htmlFor="browser-data-source">{tr("来源")}</label>
              <select
                id="browser-data-source"
                className="pref-browser-select"
                value={rangeSourceId}
                disabled={busy}
                onChange={e => setRangeSourceId(e.target.value)}
              >
                <option value="">{tr("全部来源")}</option>
                {sources.map(source => (
                  <option key={source.sourceId} value={source.sourceId}>
                    {sourceOptionTitle(source, browserApps)}
                  </option>
                ))}
              </select>
            </div>
            <div className="pref-browser-filter-group pref-browser-date-range">
              <span id="browser-date-range-label" className="pref-browser-filter-label">
                {tr("日期范围")}
              </span>
              <div
                className="pref-browser-date-inputs"
                role="group"
                aria-labelledby="browser-date-range-label"
              >
                <DatePicker
                  value={fromDate}
                  onChange={handleFromDateChange}
                  placeholder={tr("开始日期")}
                />
                <span className="pref-browser-date-sep" aria-hidden>
                  –
                </span>
                <div className="pref-browser-date-end">
                  <DatePicker
                    value={toDate}
                    onChange={handleToDateChange}
                    placeholder={tr("结束日期")}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="pref-row pref-browser-tool-row">
            <div className="pref-copy">
              <h4>{tr("按日期范围清除")}</h4>
              <p>
                {clearRangeReady
                  ? tr(
                      "仅删除或裁剪 {0} 至 {1}（{2}）的桌面网站记录，不断开连接。",
                      fromDate,
                      toDate,
                      selectedSourceLabel,
                    )
                  : tr("选择起止日期后可按范围清除，不会断开连接或改动主数据库。")}
              </p>
            </div>
            <div className="pref-browser-actions">
              <button
                type="button"
                className="pref-button"
                data-action="delete"
                disabled={busy || !clearRangeReady}
                onClick={openClearRangeDialog}
              >
                <Trash2 size={15} aria-hidden />
                {busyAction === "clear-range" ? tr("清除中…") : tr("按范围清除")}
              </button>
            </div>
          </div>

          <div className="pref-row pref-browser-tool-row">
            <div className="pref-copy">
              <h4>{tr("导出网站记录")}</h4>
              <p>
                {activeDateLabel
                  ? tr(
                      "按当前筛选导出独立网站记录（{0} · {1}），不含主数据库内容。",
                      activeDateLabel,
                      selectedSourceLabel,
                    )
                  : tr("导出全部日期的独立网站记录（{0}），不含主数据库内容。", selectedSourceLabel)}
              </p>
            </div>
            <div className="pref-browser-actions">
              <Choices<"json" | "csv">
                label={tr("导出格式")}
                disabled={busy}
                value={exportFormat}
                onChange={setExportFormat}
                options={[
                  { id: "json", label: "JSON" },
                  { id: "csv", label: "CSV" },
                ]}
              />
              <button
                type="button"
                className="pref-button"
                disabled={busy || !exportRangeValid}
                onClick={() => void handleExport()}
              >
                <Download size={15} aria-hidden />
                {busyAction === "export" ? tr("导出中…") : tr("导出网站记录")}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirm && confirm.kind === "clear-range" && (
        <SettingsDialog
          title={tr("按日期范围清除网站记录？")}
          confirm={tr("清除")}
          danger
          icon={Trash2}
          onCancel={() => setConfirm(undefined)}
          onConfirm={() => void handleClearRange(confirm)}
        >
          <p>
            <b>{tr("{0} 至 {1} · {2}", confirm.fromDate, confirm.toDate, confirm.sourceLabel)}</b>
          </p>
          <p>
            {tr("仅删除或裁剪桌面端网站记录库（browser.db）中该时段的数据，不会断开浏览器连接，也不影响插件中的记录和主数据库（snoop.db）。此操作无法撤销。")}
          </p>
          <p>{tr("清除后，这段时间不会再自动同步回来。只有在插件中「补传历史」才会恢复。")}</p>
        </SettingsDialog>
      )}

      {confirm && confirm.kind !== "clear-range" && (
        <SettingsDialog
          title={
            confirm.kind === "revoke"
              ? tr("断开浏览器连接？")
              : confirm.id
                ? tr("清除此来源的网站记录？")
                : tr("清除全部网站记录？")
          }
          confirm={confirm.kind === "clear" ? tr("清除") : tr("断开连接")}
          danger
          icon={confirm.kind === "clear" ? Trash2 : Link2Off}
          onCancel={() => setConfirm(undefined)}
          onConfirm={() => void handleConfirmSourceAction(confirm)}
        >
          {confirmSource && <p><b>{sourceOptionTitle(confirmSource, browserApps)}</b></p>}
          <p>
            {confirm.kind === "clear"
              ? tr("将删除桌面端的网站记录并解除对应连接，插件中的记录仍会保留。此操作无法撤销。")
              : tr("两端已有记录仍会保留。要继续同步，请重新配对。")}
          </p>
        </SettingsDialog>
      )}
    </section>
  );
}
