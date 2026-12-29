import { useEffect, useRef, useState } from 'react';
import { Monitor, RefreshCw } from 'lucide-react';
import { phaseLabel, type SyncStatus } from '../sync/api';
import type { HistoryPreview, HistorySelection } from '../sync/storage';
import { api } from './extensionAdapter';
import { calendarRange, dateKey, type Zone } from './format';
import ConfirmDialog, { type Confirmation } from './ConfirmDialog';
import { RangeField } from './DatePicker';

function ScopeForm({ status, zone, submit, cancel }: {
  status: SyncStatus; zone: Zone; submit: (selection: HistorySelection, prompt: string) => void; cancel: () => void;
}) {
  const [mode, setMode] = useState(status.bound ? 'range' : 'future');
  const [days, setDays] = useState<[string, string]>();
  const [preview, setPreview] = useState<{ scope: string; result: HistoryPreview }>();
  const [error, setError] = useState('');
  const selection: HistorySelection | null = mode === 'range'
    ? days ? calendarRange(...days, zone) : null
    : mode === 'all' ? 'all' : 'future';
  const scope = JSON.stringify(selection);
  const prompt = status.prompt;
  useEffect(() => {
    let current = true;
    setError('');
    if (scope !== 'null' && prompt) {
      void api.preview(JSON.parse(scope), prompt).then(result => {
        if (current) setPreview({ scope, result });
      }).catch(() => { if (current) setError('无法预览历史记录，请检查连接和日期。'); });
    }
    return () => { current = false; };
  }, [scope, prompt]);
  const ready = preview?.scope === scope ? preview.result : undefined;
  return <form className="st-field st-divider" onSubmit={event => {
    event.preventDefault();
    if (selection && prompt && ready && !error) submit(selection, prompt);
  }}>
    <label className="st-row">{status.bound ? '补传历史记录' : '同步范围'}
      <select value={mode} onChange={event => setMode(event.target.value)}>
        {!status.bound && <option value="future">仅从现在开始</option>}
        <option value="range">指定历史日期</option>
        <option value="all">全部保留历史</option>
      </select>
    </label>
    {mode === 'range' && <>
      <RangeField label="同步日期范围" today={dateKey(Date.now(), zone)} onChange={setDays} />
      <small>按{zone === 'UTC' ? ' UTC ' : '本地时间'}计算，含首尾两天。只补传确认时已有的记录。</small>
    </>}
    <p role="status">{error || (mode === 'future' ? '从确认时刻开始共享当前网站和之后的停留记录。'
      : !selection ? '请先选择日期范围。' : !ready ? '正在统计…'
      : '可同步 ' + ready.count + ' 条历史记录' +
        (ready.from !== null && ready.to !== null ? '（' + dateKey(ready.from, zone) + ' 至 ' + dateKey(ready.to - 1, zone) + '）' : '') +
        '，跳过 ' + ready.skipped + ' 条。' + (status.bound ? '' : '同时开启以后的同步。'))}</p>
    <div className="st-actions">
      <button type="button" onClick={cancel}>取消</button>
      <button type="submit" className="st-primary" disabled={!ready || !!error || (status.bound && !ready.count)}>
        {status.bound ? '确认补传' : '确认同步'}
      </button>
    </div>
  </form>;
}

function isChannelClosing(reason: unknown, includeUnavailable = false): boolean {
  if (typeof chrome !== 'undefined' && !chrome.runtime?.id) return true;
  const message = reason instanceof Error ? reason.message : String(reason ?? '');
  if (/Extension context invalidated|message port closed|Receiving end does not exist/i.test(message)) return true;
  return includeUnavailable && /后台暂时不可用/.test(message);
}

export default function DesktopSync({ zone, onPause }: { zone: Zone; onPause: (paused: boolean) => void }) {
  const [status, setStatus] = useState<SyncStatus>();
  const [history, setHistory] = useState(false);
  const [asking, setAsking] = useState<{ prompt: Confirmation; confirm: () => void }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const phase = status?.phase ?? 'off';
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (busy) return;
    const current = ++generation.current;
    let timer: number;
    async function poll() {
      try {
        const next = await api.syncStatus();
        if (current !== generation.current) return;
        setStatus(next);
        onPause(next.bound && next.paused);
        if (next.phase !== 'connected') setHistory(false);
      } catch (reason) {
        if (current !== generation.current) return;
        if (isChannelClosing(reason)) {
          if (typeof chrome !== 'undefined' && !chrome.runtime?.id) return;
        } else {
          setError('无法读取同步状态，请重新打开设置。');
        }
      }
      if (current === generation.current) timer = window.setTimeout(poll, phase === 'pairing' || phase === 'connecting' ? 750 : 2500);
    }
    void poll();
    return () => { generation.current++; window.clearTimeout(timer); };
  }, [busy, phase, onPause]);

  async function run(action: () => Promise<SyncStatus>, allowReload = false) {
    if (busy) return;
    generation.current++;
    setError('');
    setBusy(true);
    let keepBusy = false;
    try {
      const next = await action();
      setStatus(next);
      setHistory(false);
      onPause(next.bound && next.paused);
    } catch (reason) {
      if (allowReload && isChannelClosing(reason, true)) {
        // chrome.runtime.reload() closes the message channel while activating nativeMessaging.
        keepBusy = true;
        setStatus(prev => prev ? { ...prev, phase: 'connecting', problem: undefined } : prev);
        if (typeof chrome === 'undefined' || chrome.runtime?.id) {
          window.setTimeout(() => { if (mounted.current) setBusy(false); }, 400);
        }
      } else {
        setError(reason instanceof Error ? reason.message : '连接失败，请稍后重试。');
      }
    } finally {
      if (!keepBusy) setBusy(false);
    }
  }

  function connect() {
    // Keep the optional permission request on the original trusted click.
    void run(async () => {
      if (!chrome.permissions?.request || !await chrome.permissions.request({ permissions: ['nativeMessaging'] })) {
        throw new Error('未授权本机通信，插件仍可独立使用。');
      }
      return api.connect();
    }, true);
  }

  const consent = phase === 'consent';
  const paused = status?.localPaused || status?.paused;
  const label = phase !== 'connected' ? phaseLabel[phase]
    : paused ? '同步已暂停' : status?.pending ? '同步中' : '已连接';
  return <section className="st-card st-desktop" aria-labelledby="st-desktop-title">
    <div className="st-row">
      <h2 id="st-desktop-title"><Monitor />Snoop 桌面端</h2>
      <span className="web-status" data-paused={phase !== 'connected' || !!paused}>
        {status ? label : '读取中'}
      </span>
    </div>
    <p>连接后，向本机 Snoop 共享注册域名、停留时段和已同步网站的图标。任一端暂停采集时，插件也会暂停同步。两端的记录需分别清除。</p>
    {status?.bound && <div className="st-field">
      <div className="st-row"><span>待同步 {status.pending} 条</span>
        <small>{status.lastAckAt ? '最近确认 ' + new Date(status.lastAckAt).toLocaleString() : '暂无已确认记录'}</small></div>
      {status.paused && <p>来自 Snoop 的暂停仍有效，断开连接后只保留插件本地规则。</p>}
      {status.localPaused && <p>插件本地已暂停。恢复采集后，待同步记录才会发出。</p>}
      {!!status.ignoredDomains.length && <p>来自 Snoop 的忽略规则　{status.ignoredDomains.join('、')}</p>}
    </div>}
    {status?.code && <div className="st-row st-divider">
      <p>{consent ? '桌面端已确认，请核对配对码。' : '请在 Snoop 的「设置 → 采集与数据」核对配对码并允许连接。'}</p>
      <strong className="st-pair-code">{status.code}</strong>
    </div>}
    {(error || status?.problem) && <p role="alert" className="st-error">{error || status?.problem}</p>}
    <fieldset className="st-sync-controls" disabled={busy || !status}>
      {status && (consent || history && phase === 'connected') ?
        <ScopeForm key={status.prompt} status={status} zone={zone}
          submit={(selection, prompt) => void run(() => consent ? api.authorize(selection, prompt) : api.syncHistory(selection, prompt))}
          cancel={() => consent ? void run(api.disconnect) : setHistory(false)} />
        : <div className="st-actions">
          {(status?.bound || phase === 'pairing' || phase === 'connecting') &&
            <button type="button" onClick={() => {
              if (!status?.bound) return void run(api.disconnect);
              setAsking({ prompt: { title: '断开桌面端？', action: '断开连接', description: '停止共享并清空待同步队列，桌面端的采集限制也会解除。',
                note: '两端已有的记录分别保留。' }, confirm: () => void run(api.disconnect) });
            }}>{status?.bound ? '断开连接' : '取消'}</button>}
          {status?.failedSeq && <button type="button" onClick={() => {
            const { failedSeq, prompt } = status;
            setAsking({ prompt: { title: `跳过第 ${failedSeq} 条？`, action: '跳过', description: '这条记录不会同步到桌面端。', note: '本地原件仍会保留。' },
              confirm: () => void run(() => api.skipFailed(failedSeq!, prompt!), true) });
          }}>跳过第 {status.failedSeq} 条</button>}
          {phase === 'connected' ? <button type="button" onClick={() => setHistory(true)}>补传历史</button>
            : phase !== 'pairing' && phase !== 'connecting' && <button type="button" className="st-primary" onClick={connect}>
              {phase === 'off' ? '连接 Snoop' : <><RefreshCw />重试连接</>}
            </button>}
        </div>}
    </fieldset>
    {asking && <ConfirmDialog prompt={asking.prompt} close={() => setAsking(undefined)} confirm={asking.confirm} />}
  </section>;
}
