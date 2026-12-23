import { tr, getLocale } from "../../i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save as saveFile } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { ArrowUpRight, Copy, Database, Download, EyeOff, Plus, Search, Trash2, Upload, X } from "lucide-react";
import { usePermissionGuide } from "../../accessibility/usePermissionGuide";
import { invalidateCategories } from "../../categories/store";
import AppIcon from "../../components/AppIcon";
import SettingsDialog from "../../components/SettingsDialog";
import { useToast } from "../../components/shared/Toast";
import Tooltip from "../../components/shared/Tooltip";
import { invalidateRangeData } from "../../data/useRangeData";
import { formatBytes } from "../../utils/format";
import type { AppSettings } from "../Settings";
import { Row, Switch } from "./Controls";
import ImportDialog from "./ImportDialog";

interface DbInfo {
  path: string;
  size_bytes: number;
}

interface RecentApp {
  id: string;
  name: string;
}

function displayName(id: string) {
  const packageName = /^msix:([^_]+)_/i.exec(id)?.[1].split(".").pop();
  const name = packageName || (id.includes("/") || id.includes("\\")
    ? id.split(/[\\/]/).pop()?.replace(/\.exe$/i, "")
    : /\.exe$/i.test(id) ? id.slice(0, -4) : id.split(".").pop());
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : id;
}

interface Props {
  settings?: AppSettings;
  saving: boolean;
  save: (patch: Partial<AppSettings>) => Promise<boolean>;
}

export default function ActivitySettings({ settings, saving, save }: Props) {
  const [recent, setRecent] = useState<RecentApp[]>([]);
  const [db, setDb] = useState<DbInfo | null>();
  const [confirm, setConfirm] = useState<"sqlite" | "import" | "clear">();
  const [busy, setBusy] = useState<"json" | "sqlite" | "clear">();
  const [revision, setRevision] = useState(0);
  const toast = useToast();
  const { opening, openGuide } = usePermissionGuide();

  useEffect(() => {
    let current = true;
    invoke<DbInfo>("get_db_info").then(info => { if (current) setDb(info); })
      .catch(() => { if (current) setDb(null); });
    invoke<RecentApp[]>("get_recent_apps").then(apps => { if (current) setRecent(apps); })
      .catch(() => { if (current) setRecent([]); });
    return () => { current = false; };
  }, [revision]);

  async function exportData(format: "json" | "sqlite") {
    setConfirm(undefined);
    setBusy(format);
    try {
      if (format === "sqlite") {
        const saved = await invoke<boolean>("export_database");
        if (saved) toast.show({ message: tr("已导出 SQLite 数据库") });
        return;
      }
      const path = await saveFile({ defaultPath: "snoop-export.json", filters: [{ name: "JSON", extensions: ["json"] }] });
      if (!path) return;
      const rows = await invoke<unknown[]>("export_data", { startMs: null, endMs: null });
      await writeTextFile(path, JSON.stringify(rows, null, 2));
      toast.show({ message: tr("已导出 {0} 条活动记录", rows.length.toLocaleString(getLocale())) });
    } catch (error) {
      toast.show({ message: error === "destination_exists"
        ? tr("文件已存在，请换个文件名")
        : tr("导出失败，请检查保存位置后重试") });
    } finally {
      setBusy(undefined);
    }
  }

  function onMerged(count: number) {
    setConfirm(undefined);
    invalidateRangeData();
    void invalidateCategories();
    setRevision(v => v + 1);
    toast.show({ message: count === 0 ? tr("没有可新增的数据")
      : tr("已合并 {0} 条记录，保留了本地数据。", count.toLocaleString(getLocale())) });
  }

  async function clearData() {
    setConfirm(undefined);
    setBusy("clear");
    try {
      const count = await invoke<number>("clear_data", { range: { start_ms: null, end_ms: null } });
      invalidateRangeData();
      setRecent([]);
      setRevision(v => v + 1);
      toast.show({ message: tr("已清除 {0} 条活动记录", count.toLocaleString(getLocale())) });
    } catch {
      toast.show({ message: tr("清除数据失败，请重试") });
    } finally {
      setBusy(undefined);
    }
  }

  async function copyPath() {
    if (!db) return;
    try {
      await navigator.clipboard.writeText(db.path);
      toast.show({ message: tr("已复制数据库路径") });
    } catch {
      toast.show({ message: tr("复制失败，可选中路径手动复制") });
    }
  }

  return (
    <div className="pref-columns pref-activity">
      <section className="pref-card">
        <div className="pref-heading">
          <h2>{tr("活动采集")}</h2>
          <Switch label={tr("活动采集")} checked={!!settings && !settings.collection_paused}
            disabled={saving || !settings} onChange={v => save({ collection_paused: !v })} />
        </div>
        <p>{settings?.collection_paused ? tr("已暂停记录，之前的活动仍可查看。") : tr("记录应用使用、按键和鼠标活动。")}</p>
        {document.body.dataset.platform === "macos" && (
          <div className="pref-permissions">
            <button type="button" className="pref-link" disabled={opening} onClick={() => openGuide("input_monitoring")}>
              {tr("输入监控")}<ArrowUpRight size={14} aria-hidden />
            </button>
            <button type="button" className="pref-link" disabled={opening} onClick={() => openGuide("accessibility")}>
              {tr("辅助功能")}<ArrowUpRight size={14} aria-hidden />
            </button>
          </div>
        )}
        <div className="pref-heading pref-ignore-title">
          <h3>{tr("忽略名单")}</h3>
          {settings && <span>{tr("{0} 个应用", settings.ignore_list.length)}</span>}
        </div>
        <p>{tr("使用这些应用时，Snoop 会跳过活动记录。")}</p>
        <IgnoreList recent={recent} ignored={settings?.ignore_list ?? []} disabled={saving || !settings}
          persist={list => save({ ignore_list: list })} />
      </section>
      <section className="pref-card pref-storage">
        <h2>{tr("本地数据")}</h2>
        {db ? (
          <div className="pref-db">
            <div><Database size={19} />{tr("数据库大小")}</div>
            <strong>{formatBytes(db.size_bytes)}</strong>
            <div>
              <code>{db.path}</code>
              <Tooltip content={tr("复制数据库路径")}>
                <button className="pref-icon" aria-label={tr("复制数据库路径")} onClick={copyPath}><Copy size={15} /></button>
              </Tooltip>
            </div>
          </div>
        ) : <div className="pref-db" role="status">
          {db === null ? <button className="pref-link" onClick={() => setRevision(v => v + 1)}>
            {tr("无法读取存储信息，点击重试")}
          </button> : tr("正在读取存储信息…")}
        </div>}
        <Row title={tr("活动统计")} description={tr("按时段汇总应用使用和键鼠活动")}>
          <button className="pref-button" disabled={!!busy} onClick={() => exportData("json")}>
            <Download size={15} />{busy === "json" ? tr("导出中…") : tr("导出 JSON")}
          </button>
        </Row>
        <Row title={tr("完整数据库")} description={tr("含按键明细、报告、分类和 AI 调用记录")}>
          <button className="pref-button" disabled={!!busy} onClick={() => setConfirm("sqlite")}>
            <Download size={15} />{busy === "sqlite" ? tr("导出中…") : tr("导出 SQLite")}
          </button>
        </Row>
        <Row title={tr("导入数据")} description={tr("从导出文件补充或替换本地数据")}>
          <button className="pref-button" disabled={!!busy} onClick={() => setConfirm("import")}>
            <Upload size={15} />{tr("导入数据")}
          </button>
        </Row>
        <Row title={tr("清除数据")} description={tr("永久删除全部活动记录")}>
          <button className="pref-button" data-action="delete" disabled={!!busy} onClick={() => setConfirm("clear")}>
            <Trash2 size={15} />{busy === "clear" ? tr("清除中…") : tr("清除数据")}
          </button>
        </Row>
      </section>
      {confirm === "sqlite" && (
        <SettingsDialog title={tr("导出未加密的数据库？")} icon={Database} confirm={tr("选择保存位置")}
          onCancel={() => setConfirm(undefined)} onConfirm={() => exportData("sqlite")}>
          {tr("任何拿到文件的人都能查看活动记录和已保存的 AI 请求原文。文件不含 API 密钥，请妥善保管。")}
        </SettingsDialog>
      )}
      {confirm === "import" && <ImportDialog onMerged={onMerged} onClose={() => setConfirm(undefined)} />}
      {confirm === "clear" && (
        <SettingsDialog title={tr("清除全部活动记录？")} icon={Trash2} confirm={tr("确认清除")} danger
          onCancel={() => setConfirm(undefined)} onConfirm={clearData}>
          {tr("应用活动、键鼠统计和心跳记录都会从本机删除。此操作无法撤销。")}
        </SettingsDialog>
      )}
    </div>
  );
}

function IgnoreList({ recent, ignored, disabled, persist }: {
  recent: RecentApp[];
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
  const search = query.toLowerCase();
  const matches = recent.filter(({ id, name }) =>
    !ignored.includes(id) && !ignored.includes(name)
    && (id.toLowerCase().includes(search) || name.toLowerCase().includes(search))
  ).slice(0, 8);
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
        <input type="text" role="combobox" aria-label={tr("添加忽略应用")} autoComplete="off"
          aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? "pref-recent" : undefined}
          aria-activedescendant={selected ? "pref-option-" + index : undefined}
          aria-invalid={duplicate} placeholder={tr("搜索应用或输入名称、路径、Bundle ID")}
          readOnly={disabled} value={input} onFocus={() => { if (!disabled) setOpen(true); }} onBlur={close}
          onClick={() => setOpen(true)}
          onChange={e => { setInput(e.target.value); setOpen(true); setIndex(-1); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") close();
            if (e.key === "Enter") void add(selected?.id ?? query);
            if ((e.key === "ArrowDown" || e.key === "ArrowUp") && matches.length) {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              const next = ((index < 0 && step < 0 ? 0 : index) + step + matches.length) % matches.length;
              setIndex(next);
              setOpen(true);
            }
          }} />
        <button className="pref-icon" onClick={() => add(query)} disabled={disabled || !query || duplicate}
          aria-label={tr("添加到忽略名单")}><Plus size={18} /></button>
        {expanded && (
          <ul role="listbox" aria-label={tr("最近应用")} id="pref-recent" ref={list} className="pref-options scroll-area">
            {matches.map(({ id, name }, i) => (
              <li key={id} role="option" id={"pref-option-" + i} aria-selected={index === i}
                onMouseDown={e => e.preventDefault()} onClick={() => add(id)} onMouseMove={() => { if (i !== index) setIndex(i); }}>
                <AppLabel id={id} appName={name} /><Plus size={15} />
              </li>
            ))}
          </ul>
        )}
      </div>
      {duplicate && <p role="status">{tr("这个应用已在忽略名单中")}</p>}
      {ignored.length ? (
        <ul className="pref-ignored scroll-area" aria-label={tr("已忽略的应用")}>
          {ignored.map(id => (
            <li key={id}>
              <AppLabel id={id} appName={recent.find(app => app.id === id)?.name} />
              <Tooltip content={tr("移出忽略名单")}>
                <button aria-label={tr("移除 ") + id} className="pref-icon" disabled={disabled}
                  onClick={() => persist(ignored.filter(other => other !== id))}><X size={16} /></button>
              </Tooltip>
            </li>
          ))}
        </ul>
      ) : <div className="pref-empty"><EyeOff size={24} />{tr("暂无忽略应用")}</div>}
    </>
  );
}

function AppLabel({ id, appName }: { id: string; appName?: string }) {
  const name = appName || displayName(id);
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
