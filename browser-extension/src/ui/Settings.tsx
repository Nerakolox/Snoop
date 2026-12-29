import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Clock3, Download, EyeOff, FileDown, FileUp,
  Info, LockKeyhole, Plus, RefreshCw, ShieldCheck, Trash2, X,
} from 'lucide-react';
import { normalizeDomainInput } from '../core/domain';
import { onIconEvent } from '../core/favicon';
import { requireDomain } from '../data-management/normalization';
import type { DeleteOptions, ExportOptions, FaviconRefresh } from '../shared/messages';
import type { ExtensionSettings } from '../shared/types';
import { api, getExtensionInfo } from './extensionAdapter';
import DesktopSync from './DesktopSync';
import ConfirmDialog, { type Confirmation } from './ConfirmDialog';
import { deletionNotice } from '../sync/api';
import { calendarRange, dateKey, type Zone } from './format';
import { RangeField } from './DatePicker';
import Toast, { type Notice } from './Toast';
import PageShell, { PauseControl } from './PageShell';
import '../ui-styles/settings.css';

type Operation = () => Promise<string | Notice | void>;
type PendingConfirmation = Confirmation & { execute: Operation };
const retentionOptions = [1, 7, 30, 90, 180, 365];

function message(error: unknown) {
  return error instanceof Error && error.message ? error.message : '操作失败，请稍后重试。';
}

// 历史按网站而非主机存储，不能把子域筛选静默扩大到整个网站。
function historyDomain(input: string): string {
  try {
    return requireDomain(input.trim());
  } catch {
    throw new Error('请填写网站排行中的域名，如 example.com，不支持通配符或网址路径。');
  }
}

function zoneLabel(zone: Zone) {
  return zone === 'UTC' ? 'UTC' : `本地时间（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`;
}

function dateRange(start: string, end: string, zone: Zone) {
  if (!start || !end) throw new Error('请先选择日期范围。');
  if (start < '1970-01-01' || end < '1970-01-01') {
    throw new Error('日期范围无效，最早仅支持 1970-01-01。');
  }
  const { from, to } = calendarRange(start, end, zone);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || from >= to) {
    throw new Error('日期范围无效，结束日期不能早于开始日期。');
  }
  return { from, to };
}

function download(text: string, { format, summary }: ExportOptions) {
  const type = format === 'json' ? 'application/json' : 'text/csv';
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `snoop-${summary ? 'summary' : 'details'}-${Date.now()}.${format}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Choices<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  return (
    <div className="st-choices" role="radiogroup" aria-label={label}>
      {options.map(([id, text]) => (
        <label key={id}>
          <input type="radio" name={label} value={id} checked={value === id} onChange={() => onChange(id)} />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}

function DateFields({ zone, required = false }: { zone: Zone; required?: boolean }) {
  const purpose = required ? '清除' : '导出';
  return (
    <div className="st-field">
      <div className="st-row">
        <span>日期范围{!required && '（可选）'}</span>
        <small>{zone === 'UTC' ? 'UTC' : '本地时间'} · 含首尾两天</small>
      </div>
      <RangeField label={`${purpose}日期范围`} today={dateKey(Date.now(), zone)} />
    </div>
  );
}

// 首次聚焦时才读取全部历史；数据变动后父组件换 version，已读过的列表随之重读。
function useSiteNames(version: number) {
  const [wanted, setWanted] = useState(false);
  const [sites, setSites] = useState<string[]>([]);
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    api.getSiteStats({ from: 0, to: Date.now() }).then(
      rows => { if (active) setSites([...rows].sort((a, b) => b.durationMs - a.durationMs).map(row => row.domain)); },
      () => { if (active) setSites([]); },
    );
    return () => { active = false; };
  }, [wanted, version]);
  return { sites, load: () => setWanted(true) };
}

function SiteOptions({ id, sites }: { id: string; sites: string[] }) {
  return <datalist id={id}>{sites.map(site => <option key={site} value={site} />)}</datalist>;
}

function Transfer({ zone, version, run, onImported, onError }: {
  zone: Zone;
  version: number;
  run: (task: Operation) => void;
  onImported: () => void;
  onError: (text: string) => void;
}) {
  const [format, setFormat] = useState<ExportOptions['format']>('json');
  const [content, setContent] = useState<'details' | 'summary'>('details');
  const fileInput = useRef<HTMLInputElement>(null);
  const names = useSiteNames(version);

  function exportFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const start = String(data.get('start') ?? '');
    const end = String(data.get('end') ?? '');
    const site = String(data.get('domain') ?? '').trim();
    const options: ExportOptions = { format, summary: content === 'summary' };
    try {
      if (start || end) options.range = dateRange(start, end, zone);
      if (site) options.domain = historyDomain(site);
    } catch (reason) {
      onError(message(reason));
      return;
    }
    run(async () => {
      download(await api.exportData(options), options);
      return '已生成导出文件，请在浏览器下载列表中查看。';
    });
  }

  function importFile(file: File) {
    run(async () => {
      const source = await file.text();
      let payload: unknown;
      try {
        payload = JSON.parse(source);
      } catch {
        throw new Error('无法解析 JSON，请选择完整的 JSON 明细文件。');
      }
      const { imported, skipped } = await api.importData(payload);
      onImported();
      return `导入完成：新增 ${imported} 条，跳过 ${skipped} 条。`;
    });
  }

  return (
    <>
      <form className="st-card" onSubmit={exportFile} autoComplete="off">
        <h2><FileDown />导出数据</h2>
        <div className="st-pair">
          <div className="st-field">
            <span>导出内容</span>
            <Choices label="导出内容" value={content} onChange={setContent}
              options={[['details', '明细'], ['summary', '汇总']]} />
          </div>
          <div className="st-field">
            <span>文件格式</span>
            <Choices label="文件格式" value={format} onChange={setFormat}
              options={[['json', 'JSON'], ['csv', 'CSV']]} />
          </div>
        </div>
        <DateFields zone={zone} />
        <label className="st-field">
          网站（可选）
          <input name="domain" type="text" spellCheck={false} placeholder="如 example.com，留空导出所有网站"
            list="st-export-sites" onFocus={names.load} />
        </label>
        <SiteOptions id="st-export-sites" sites={names.sites} />
        <div className="st-row">
          <p>{content === 'summary' ? '按网站汇总，不能用于恢复明细。'
            : format === 'json' ? 'JSON 明细可用于备份和导入。' : 'CSV 明细可用电子表格查看。'}</p>
          <button className="st-primary" type="submit"><Download />导出 {format.toUpperCase()}</button>
        </div>
      </form>
      <section className="st-card">
        <div className="st-row">
          <h2><FileUp />导入 JSON</h2>
          <input type="file" hidden accept=".json,application/json" ref={fileInput} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) importFile(file);
          }} />
          <button type="button" onClick={() => fileInput.current?.click()}>选择文件</button>
        </div>
        <p>仅合并 JSON 明细，自动跳过重复记录，不更改设置。恢复的记录不会自动同步到桌面端。</p>
      </section>
    </>
  );
}

function ClearData({ zone, version, ask, onDeleted, onReset }: {
  zone: Zone;
  version: number;
  ask: (confirmation: PendingConfirmation) => void;
  onDeleted: () => void;
  onReset: () => Promise<void>;
}) {
  const [scope, setScope] = useState<'domain' | 'range' | 'all' | 'reset'>('domain');
  const [error, setError] = useState('');
  const [cleared, setCleared] = useState(0);
  const names = useSiteNames(version);
  const action = scope === 'reset' ? '重置插件' : scope === 'all' ? '清空全部记录' : '清除记录';

  function requestClear(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    let options: DeleteOptions;
    let description: string;
    try {
      if (scope === 'domain') {
        const domain = historyDomain(String(data.get('domain') ?? ''));
        options = { domain };
        description = `将删除 ${domain} 的所有历史记录，包括归入该网站的子域记录。`;
      } else if (scope === 'range') {
        const start = String(data.get('start') ?? '');
        const end = String(data.get('end') ?? '');
        options = { range: dateRange(start, end, zone) };
        description = `按${zoneLabel(zone)}清除 ${start} 至 ${end} 的所有网站记录，含首尾两天。`;
      } else if (scope === 'all') {
        options = { all: true };
        description = '将删除所有网站的全部历史记录，保留忽略列表和其他设置。';
      } else {
        options = { all: true, reset: true };
        description = '将断开桌面端连接，清空全部历史记录和忽略列表，暂停采集，恢复本地时区和永久保留。';
      }
    } catch (reason) {
      setError(message(reason));
      return;
    }
    setError('');
    ask({
      title: `确认${action}？`, description: description + deletionNotice, action,
      execute: async () => {
        const deleted = await api.deleteData(options);
        onDeleted();
        form.querySelectorAll<HTMLInputElement>('input[type="text"]').forEach(input => {
          input.value = '';
        });
        setCleared(n => n + 1);
        if (options.reset) {
          await onReset();
          setScope('domain');
        }
        return `已清除 ${deleted} 条记录${options.reset ? '，设置已重置，采集已暂停' : ''}。`;
      },
    });
  }

  return (
    <form className="st-card st-clear" autoComplete="off" onSubmit={requestClear} onChange={() => setError('')}>
      <h2><Trash2 />清除数据</h2>
      <Choices label="清除范围" value={scope} onChange={setScope}
        options={[['domain', '按网站'], ['range', '按日期'], ['all', '全部记录'], ['reset', '重置插件']]} />
      {scope === 'domain' && <>
        <input type="text" name="domain" aria-label="清除网站" required
          placeholder="要清除的网站，如 example.com" spellCheck={false} list="st-clear-sites" onFocus={names.load} />
        <SiteOptions id="st-clear-sites" sites={names.sites} />
      </>}
      {scope === 'range' && <DateFields key={cleared} zone={zone} required />}
      {error && <p className="st-error" role="alert">{error}</p>}
      <div className="st-row">
        <p>{scope === 'reset' ? '清空全部记录、恢复默认设置并暂停采集。' : '保留设置，删除的记录无法恢复。'}</p>
        <button type="submit" className="st-destructive">{action}</button>
      </div>
    </form>
  );
}

function RefreshIcons() {
  const [progress, setProgress] = useState<FaviconRefresh | null>(null);
  const [result, setResult] = useState('');
  const mounted = useRef(true);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
    };
  }, []);

  async function refresh() {
    if (progress) return;
    setProgress({ done: 0, total: 0, updated: 0, unavailable: 0 });
    const unsubscribe = onIconEvent(event => {
      if (mounted.current && 'progress' in event) setProgress(event.progress);
    });
    unsubscribeRef.current = unsubscribe;
    try {
      const { total, updated, unavailable } = await api.refreshFavicons();
      if (!mounted.current) return;
      const missing = unavailable ? `有 ${unavailable} 个未取到图标，保留原样。` : '';
      setResult(total ? `已检查 ${total} 个网站，更新 ${updated} 个图标。${missing}` : '暂无可刷新的网站记录。');
    } catch (error) {
      if (!mounted.current) return;
      setResult(message(error) === '未知操作'
        ? '插件后台版本较旧，请在扩展管理页重新加载 Snoop 后再试。'
        : `刷新图标失败：${message(error)}`);
    } finally {
      unsubscribe();
      if (unsubscribeRef.current === unsubscribe) unsubscribeRef.current = null;
      if (mounted.current) setProgress(null);
    }
  }

  return <div className="st-field st-divider">
    <div className="st-row">
      <span>网站图标</span>
      <button type="button" aria-label="刷新网站图标" disabled={!!progress} onClick={refresh}>
        <RefreshCw aria-hidden />{progress ? (progress.total ? `${progress.done} / ${progress.total}` : '刷新中…') : '刷新网站图标'}
      </button>
    </div>
    <p role="status">{progress ? '正在从浏览器本地读取图标…' : result || '访问网站时自动更新。也可以从浏览器本地重新读取所有已记录网站的图标。'}</p>
  </div>;
}

function About() {
  const { name, version, dev } = getExtensionInfo();
  if (!version) return null;
  return (
    <section className="st-card st-about">
      <h2><Info />关于</h2>
      <div className="st-row">
        <span>{name}</span>
        <span className="st-version">
          <code>v{version}</code>
          {dev && <span className="st-badge">开发版</span>}
        </span>
      </div>
    </section>
  );
}

export default function Settings({ initial, tools }: { initial?: ExtensionSettings; tools?: HTMLElement | null }) {
  const [desktopPaused, setDesktopPaused] = useState(false);
  const [settings, setSettings] = useState<ExtensionSettings | null>(initial ?? null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmation, setConfirmation] = useState<PendingConfirmation | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const refreshSites = () => setHistoryVersion(value => value + 1);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  function openConfirmation(next: PendingConfirmation) {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirmation(next);
  }

  useEffect(() => {
    if (confirmation || busy || !returnFocusRef.current) return;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target.isConnected && !target.matches(':disabled')) {
      target.focus();
    }
  }, [confirmation, busy]);

  // 返回统计页时同步弹窗中的暂停和忽略操作，避免读取结果覆盖正在保存的设置。
  useEffect(() => {
    if (busy || confirmation) return;
    let active = true;
    async function refresh() {
      try {
        const status = await api.getStatus();
        if (active) {
          setSettings(status.settings);
          setLoadError('');
        }
      } catch (reason) {
        if (!active) return;
        if (settings) setNotice({ text: `同步最新设置失败：${message(reason)}`, error: true });
        else setLoadError(message(reason));
      }
    }
    if (!settings && !loadError) void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [settings, loadError, busy, confirmation]);

  const closeNotice = useCallback(() => setNotice(null), []);

  async function run(task: Operation) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const done = await task();
      if (done) setNotice(typeof done === 'string' ? { text: done } : done);
    } catch (error) {
      setNotice({ text: message(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  function addRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const rule = normalizeDomainInput(String(new FormData(form).get('rule') ?? ''));
    if (!rule) {
      setNotice({ text: '请填写有效的主机名或通配规则，例如 *.example.com。', error: true });
      return;
    }
    if (settings?.ignoredDomains.includes(rule)) {
      setNotice({ text: '这条规则已在忽略列表中。', error: true });
      return;
    }
    void run(async () => {
      setSettings(await api.ignoreDomain(rule));
      form.reset();
      return `已添加忽略规则：${rule}`;
    });
  }

  function changeRetention(days: number | null) {
    const save = async () => {
      setSettings(await api.setRetention(days));
      refreshSites();
      return days === null ? '已设为永久保留。' : `已改为保留最近 ${days} 天的记录。`;
    };
    if (days !== null && days < (settings?.retentionDays ?? Infinity)) {
      openConfirmation({
        title: '缩短保留期限？', action: `仅保留 ${days} 天`, execute: save,
        description: `超过 ${days} 天的历史记录将被自动删除。` + deletionNotice,
      });
    } else {
      void run(save);
    }
  }

  const header = <h1 className="page-header-title">设置与数据管理</h1>;

  return (
    <PageShell className="ext-settings" header={header}>
      {tools && settings && !loadError && createPortal(
        <>
          <span className="web-status" data-paused={settings.paused || desktopPaused}>{desktopPaused ? '桌面端已暂停' : settings.paused ? '已暂停' : '采集已开启'}</span>
          <PauseControl paused={settings.paused} desktopPaused={desktopPaused} disabled={busy} onClick={() => run(async () => {
            setSettings(await api.setPaused(!settings.paused));
            if (settings.paused && desktopPaused) return '已解除本地暂停，桌面端暂停仍然生效。';
            return settings.paused ? '已恢复采集。' : '已暂停采集，已有记录不受影响。';
          })} />
        </>, tools)}
      {loadError ? (
        <div className="st-card" role="alert">
          <p className="st-error">无法读取设置：{loadError}</p>
          <button type="button" onClick={() => { setSettings(null); setLoadError(''); }}>重试</button>
        </div>
      ) : !settings ? <p role="status">正在读取设置…</p> : (
        <fieldset className="st-columns" disabled={busy} aria-busy={busy}>
          <div className="st-column">
            <section className="st-card">
              <h2><ShieldCheck />采集与隐私</h2>
              <p>默认只在当前浏览器保存网站域名和停留时段。连接桌面端需单独授权，不上传云端。不保存网址路径、搜索词或网页内容。导出文件请妥善保管。</p>
              <div className="st-row st-divider">
                <span className="st-locked"><LockKeyhole />无痕窗口</span>
                <small>始终不采集</small>
              </div>
            </section>
            <section className="st-card">
              <div className="st-row">
                <h2><EyeOff />忽略网站</h2><small>{settings.ignoredDomains.length} 条规则</small>
              </div>
              <p><code>example.com</code> 只忽略该主机；<code>*.example.com</code> 同时忽略根域和所有子域。已有记录不受影响。</p>
              <form className="st-add" onSubmit={addRule} autoComplete="off">
                <input name="rule" type="text" required aria-label="忽略规则" spellCheck={false}
                  placeholder="主机名或 *.example.com" />
                <button type="submit"><Plus />添加</button>
              </form>
              {settings.ignoredDomains.length === 0 ? <small>暂未忽略任何网站</small> : (
                <ul className="st-rules" aria-label="已忽略的网站">
                  {settings.ignoredDomains.map(rule => (
                    <li key={rule}>
                      <code>{rule}</code><small>{rule.startsWith('*.') ? '根域及子域' : '仅此主机'}</small>
                      <button type="button" className="st-icon" aria-label={`移除忽略规则 ${rule}`} data-tip="移除忽略规则"
                        onClick={() => run(async () => {
                          setSettings(await api.removeIgnoredDomain(rule));
                          return { text: `已移除忽略规则：${rule}`, action: { label: '撤销', run: () => run(async () => {
                            setSettings(await api.ignoreDomain(rule));
                          }) } };
                        })}><X /></button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="st-card">
              <h2><Clock3 />时间与存储</h2>
              <div className="st-field">
                <div className="st-row">
                  <span>显示时区</span>
                  <Choices label="显示时区" value={settings.timeZone} options={[['local', '本地'], ['UTC', 'UTC']]}
                    onChange={zone => run(async () => { setSettings(await api.setTimeZone(zone)); })} />
                </div>
                <p>按{zoneLabel(settings.timeZone)}显示时间，以当天零点划分日期。切换时区不改变使用时长。</p>
              </div>
              <div className="st-field st-divider">
                <label className="st-row">
                  保留期限
                  <select value={settings.retentionDays ?? ''} onChange={event => {
                    changeRetention(event.target.value ? Number(event.target.value) : null);
                  }}>
                    <option value="">永久保留</option>
                    {settings.retentionDays !== null && !retentionOptions.includes(settings.retentionDays) &&
                      <option value={settings.retentionDays}>{settings.retentionDays} 天</option>}
                    {retentionOptions.map(days => <option key={days} value={days}>最近 {days} 天</option>)}
                  </select>
                </label>
                <p>到期后只删除插件中的旧记录。已同步的桌面副本和已导出的文件仍会保留。</p>
              </div>
              <RefreshIcons />
            </section>
            <About />
          </div>
          <div className="st-column">
            <DesktopSync zone={settings.timeZone} onPause={setDesktopPaused} />
            <Transfer zone={settings.timeZone} version={historyVersion} run={run} onImported={refreshSites} onError={text => setNotice({ text, error: true })} />
            <ClearData zone={settings.timeZone} version={historyVersion} ask={openConfirmation} onDeleted={refreshSites} onReset={async () => {
              const status = await api.getStatus();
              setSettings(status.settings);
            }} />
          </div>
        </fieldset>
      )}
      {notice && <Toast key={notice.text} notice={notice} close={closeNotice} />}
      {confirmation && <ConfirmDialog prompt={confirmation} close={() => setConfirmation(null)}
        confirm={() => void run(confirmation.execute)} />}
    </PageShell>
  );
}
