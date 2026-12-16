import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save as saveFile } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { Copy, Database, Download, EyeOff, Plus, Search, Trash2, X } from "lucide-react";
import AppIcon from "../../components/AppIcon";
import SettingsDialog from "../../components/SettingsDialog";
import { useToast } from "../../components/shared/Toast";
import Tooltip from "../../components/shared/Tooltip";
import { invalidateRangeData } from "../../data/useRangeData";
import type { AppSettings } from "../Settings";
import { Row, Switch } from "./Controls";

interface DbInfo {
  path: string;
  size_bytes: number;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function displayName(id: string) {
  const name = id.includes("/") || id.includes("\\")
    ? id.split(/[\\/]/).pop()?.replace(/\.exe$/i, "")
    : /\.exe$/i.test(id) ? id.slice(0, -4) : id.split(".").pop();
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : id;
}

interface Props {
  settings?: AppSettings;
  saving: boolean;
  save: (patch: Partial<AppSettings>) => Promise<boolean>;
}

export default function ActivitySettings({ settings, saving, save }: Props) {
  const [recent, setRecent] = useState<string[]>([]);
  const [db, setDb] = useState<DbInfo | null>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<"export" | "clear">();
  const [revision, setRevision] = useState(0);
  const toast = useToast();

  useEffect(() => {
    let current = true;
    invoke<DbInfo>("get_db_info").then(info => { if (current) setDb(info); })
      .catch(() => { if (current) setDb(null); });
    invoke<string[]>("get_recent_apps").then(apps => { if (current) setRecent(apps.filter(Boolean)); })
      .catch(() => { if (current) setRecent([]); });
    return () => { current = false; };
  }, [revision]);

  async function exportData() {
    setBusy("export");
    try {
      const path = await saveFile({ defaultPath: "snoop-export.json", filters: [{ name: "JSON", extensions: ["json"] }] });
      if (!path) return;
      const rows = await invoke<unknown[]>("export_data", { startMs: null, endMs: null });
      await writeTextFile(path, JSON.stringify(rows, null, 2));
      toast.show({ message: `已导出 ${rows.length.toLocaleString()} 条活动记录` });
    } catch {
      toast.show({ message: "导出失败，请检查保存位置后重试" });
    } finally {
      setBusy(undefined);
    }
  }

  async function clearData() {
    setConfirm(false);
    setBusy("clear");
    try {
      const count = await invoke<number>("clear_data", { range: { start_ms: null, end_ms: null } });
      invalidateRangeData();
      setRecent([]);
      setRevision(v => v + 1);
      toast.show({ message: `已清除 ${count.toLocaleString()} 条活动记录` });
    } catch {
      toast.show({ message: "清除数据失败，请重试" });
    } finally {
      setBusy(undefined);
    }
  }

  async function copyPath() {
    if (!db) return;
    try {
      await navigator.clipboard.writeText(db.path);
      toast.show({ message: "已复制数据库路径" });
    } catch {
      toast.show({ message: "复制失败，可选中路径手动复制" });
    }
  }

  return (
    <div className="pref-columns pref-activity">
      <section className="pref-card">
        <div className="pref-heading">
          <h2>活动采集</h2>
          <Switch label="活动采集" checked={!!settings && !settings.collection_paused}
            disabled={saving || !settings} onChange={v => save({ collection_paused: !v })} />
        </div>
        <p>{settings?.collection_paused ? "已暂停记录，之前的活动仍可查看。" : "记录应用使用、按键和鼠标活动。"}</p>
        <div className="pref-heading pref-ignore-title">
          <h3>忽略名单</h3>
          {settings && <span>{settings.ignore_list.length} 个应用</span>}
        </div>
        <p>使用这些应用时，Snoop 会跳过活动记录。</p>
        <IgnoreList recent={recent} ignored={settings?.ignore_list ?? []} disabled={saving || !settings}
          persist={list => save({ ignore_list: list })} />
      </section>
      <section className="pref-card pref-storage">
        <h2>本地数据</h2>
        {db ? (
          <div className="pref-db">
            <div><Database size={19} />数据库大小</div>
            <strong>{formatBytes(db.size_bytes)}</strong>
            <div>
              <code>{db.path}</code>
              <Tooltip content="复制数据库路径">
                <button className="pref-icon" aria-label="复制数据库路径" onClick={copyPath}><Copy size={15} /></button>
              </Tooltip>
            </div>
          </div>
        ) : <div className="pref-db" role="status">
          {db === null ? <button className="pref-link" onClick={() => setRevision(v => v + 1)}>
            无法读取存储信息，点击重试
          </button> : "正在读取存储信息…"}
        </div>}
        <Row title="导出数据" description="导出全部活动统计为 JSON">
          <button className="pref-button" disabled={!!busy} onClick={exportData}>
            <Download size={15} />{busy === "export" ? "导出中…" : "导出"}
          </button>
        </Row>
        <Row title="清除数据" description="永久删除全部活动记录">
          <button className="pref-button" data-action="delete" disabled={!!busy} onClick={() => setConfirm(true)}>
            <Trash2 size={15} />{busy === "clear" ? "清除中…" : "清除数据"}
          </button>
        </Row>
      </section>
      {confirm && (
        <SettingsDialog title="清除全部活动记录？" icon={Trash2} confirm="确认清除" danger
          onCancel={() => setConfirm(false)} onConfirm={clearData}>
          应用活动、键鼠统计和心跳记录都会从本机删除。此操作无法撤销。
        </SettingsDialog>
      )}
    </div>
  );
}

function IgnoreList({ recent, ignored, disabled, persist }: {
  recent: string[];
  ignored: string[];
  disabled: boolean;
  persist: (list: string[]) => Promise<boolean>;
}) {
  const [input, setInput] = useState("");
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  const list = useRef<HTMLUListElement>(null);
  const query = input.trim();
  const duplicate = ignored.includes(query);
  const matches = recent.filter(id => !ignored.includes(id) && id.toLowerCase().includes(query.toLowerCase())).slice(0, 8);
  const expanded = !disabled && open && matches.length > 0;
  const selected = expanded ? matches[index] : undefined;

  // 从关闭状态按 ↑ 会直接选中末项，等列表挂载后再把它移入视口。
  useLayoutEffect(() => {
    if (selected) list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, selected]);

  function close() {
    setOpen(false);
    setIndex(-1);
  }

  async function add(id: string) {
    if (disabled || !id || ignored.includes(id)) return;
    close();
    if (await persist([...ignored, id])) setInput("");
  }

  return (
    <>
      <div className="pref-search">
        <Search size={16} />
        <input type="text" role="combobox" aria-label="添加忽略应用" autoComplete="off"
          aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? "pref-recent" : undefined}
          aria-activedescendant={selected ? "pref-option-" + index : undefined}
          aria-invalid={duplicate} placeholder="搜索应用或输入名称、路径、Bundle ID"
          readOnly={disabled} value={input} onFocus={() => { if (!disabled) setOpen(true); }} onBlur={close}
          onClick={() => setOpen(true)}
          onChange={e => { setInput(e.target.value); setOpen(true); setIndex(-1); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") close();
            if (e.key === "Enter") void add(selected ?? query);
            if ((e.key === "ArrowDown" || e.key === "ArrowUp") && matches.length) {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              const next = ((index < 0 && step < 0 ? 0 : index) + step + matches.length) % matches.length;
              setIndex(next);
              setOpen(true);
            }
          }} />
        <button className="pref-icon" onClick={() => add(query)} disabled={disabled || !query || duplicate}
          aria-label="添加到忽略名单"><Plus size={18} /></button>
        {expanded && (
          <ul role="listbox" aria-label="最近应用" id="pref-recent" ref={list} className="pref-options scroll-area">
            {matches.map((id, i) => (
              <li key={id} role="option" id={"pref-option-" + i} aria-selected={index === i}
                onMouseDown={e => e.preventDefault()} onClick={() => add(id)} onMouseMove={() => { if (i !== index) setIndex(i); }}>
                <AppLabel id={id} /><Plus size={15} />
              </li>
            ))}
          </ul>
        )}
      </div>
      {duplicate && <p role="status">这个应用已在忽略名单中</p>}
      {ignored.length ? (
        <ul className="pref-ignored scroll-area" aria-label="已忽略的应用">
          {ignored.map(id => (
            <li key={id}>
              <AppLabel id={id} />
              <Tooltip content="移出忽略名单">
                <button aria-label={"移除 " + id} className="pref-icon" disabled={disabled}
                  onClick={() => persist(ignored.filter(other => other !== id))}><X size={16} /></button>
              </Tooltip>
            </li>
          ))}
        </ul>
      ) : <div className="pref-empty"><EyeOff size={24} />暂无忽略应用</div>}
    </>
  );
}

function AppLabel({ id }: { id: string }) {
  const name = displayName(id);
  return (
    <>
      <AppIcon appName={name} bundleId={id} size={26} />
      <Tooltip content={id}>
        <div className="pref-app-label">
          <strong>{name}</strong>
          {name !== id && <span>{id}</span>}
        </div>
      </Tooltip>
    </>
  );
}
