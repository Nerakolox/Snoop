import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, FileUp, LayoutGrid, LoaderCircle } from "lucide-react";
import snoopIcon from "../../assets/snoop-icon-64.png";
import Modal, { ModalClose } from "../../components/shared/Modal";
import { featureText, getLocale, tr } from "../../i18n";
import { formatBytes, formatDuration } from "../../utils/format";
import { Choices } from "./Controls";

type ImportSource = "snoop" | "tai";
type ImportMode = "merge" | "replace";

interface ImportCounts {
  activity_rows: number;
  key_detail_rows: number;
  heartbeat_rows: number;
  report_rows: number;
  category_rows: number;
  assignment_rows: number;
  ai_audit_rows: number;
  unmapped_rows: number;
  /** Snoop imports may report externally sourced application-usage rows. */
  imported_usage_rows?: number;
}

interface ImportSummary extends ImportCounts {
  additions: ImportCounts;
  fingerprint: string;
  size_bytes: number;
  format_version: number | null;
  schema_version: number;
  source_app_version: string | null;
  compatibility: "versioned" | "legacy";
}

interface TaiImportSummary {
  fingerprint: string;
  size_bytes: number;
  first_date: string;
  last_date: string;
  app_count: number;
  hourly_rows: number;
  daily_rows: number;
  invalid_rows: number;
  web_rows: number;
  added: number;
  updated: number;
  duplicates: number;
  overlaps: number;
  duration_ms: number;
}

type ImportPreview =
  | { source: "snoop"; path: string; summary: ImportSummary }
  | { source: "tai"; path: string; timezone: string; summary: TaiImportSummary };

const extensions = ["db", "sqlite", "sqlite3"];
const defaultTimezone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();
const intlWithTimeZones = Intl as typeof Intl & {
  supportedValuesOf?: (key: "timeZone") => string[];
};
const timezoneOptions = Array.from(new Set([
  defaultTimezone,
  "UTC",
  ...(intlWithTimeZones.supportedValuesOf?.("timeZone") ?? []),
]));

function total(counts: ImportCounts) {
  return Object.values(counts).reduce((sum, value) => sum + (typeof value === "number" ? value : 0), 0);
}

function fileName(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

function isTaiDataFile(path: string) {
  return path.toLowerCase().endsWith(".db");
}

interface Props {
  onClose: () => void;
  onMerged: (count: number) => void;
}

export default function ImportDialog({ onClose, onMerged }: Props) {
  const [source, setSource] = useState<ImportSource>("snoop");
  const [timezone, setTimezone] = useState(defaultTimezone);
  const [mode, setMode] = useState<ImportMode>("merge");
  const [preview, setPreview] = useState<ImportPreview>();
  const [busy, setBusy] = useState<"choosing" | "checking" | "importing">();
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const zone = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);

  // 原生拖放与系统选择器共用一次校验，路径、来源和时区必须始终来自同一份预览。
  const selectFile = useCallback(async (dropped?: string[]) => {
    if (pending.current) return;
    pending.current = true;
    setDragging(false);
    const selectedSource = source;
    const selectedTimezone = timezone;
    try {
      if (dropped && dropped.length !== 1) {
        setPreview(undefined);
        setError(tr("请一次只拖入一个 SQLite 文件。"));
        return;
      }
      if (!dropped) setBusy("choosing");
      const path = dropped ? dropped[0] : await openFile({
        title: selectedSource === "tai" ? tr("选择 Tai 的 Data/data.db") : tr("选择 Snoop SQLite 数据库"),
        filters: [{ name: "SQLite", extensions: selectedSource === "tai" ? ["db"] : extensions }],
        multiple: false,
        directory: false,
      });
      if (!path) return;
      setPreview(undefined);
      setError(undefined);
      if (selectedSource === "tai") {
        if (!isTaiDataFile(path)) {
          setError(tr("请先退出 Tai，再选择独立的 data.db 文件"));
          return;
        }
        setBusy("checking");
        const summary = await invoke<TaiImportSummary>("inspect_tai_database", {
          path,
          timezone: selectedTimezone,
        });
        setPreview({ source: "tai", path, timezone: selectedTimezone, summary });
      } else {
        if (!extensions.some(ext => path.toLowerCase().endsWith(`.${ext}`))) {
          setError(tr("请选择 .db、.sqlite 或 .sqlite3 文件。"));
          return;
        }
        setBusy("checking");
        const summary = await invoke<ImportSummary>("inspect_database", { path });
        setMode("merge");
        setPreview({ source: "snoop", path, summary });
      }
    } catch (err) {
      setPreview(undefined);
      setError(typeof err === "string"
        ? featureText(err)
        : selectedSource === "tai"
          ? tr("请选择 Tai 的未加密 SQLite 数据库")
          : tr("导入文件无法读取，请选择 Snoop 导出的未加密 SQLite 文件"));
    } finally {
      pending.current = false;
      setBusy(undefined);
    }
  }, [source, timezone]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const listener = getCurrentWindow().onDragDropEvent(({ payload }) => {
      if (disposed || pending.current) return;
      if (payload.type === "leave") return setDragging(false);
      // 拖放事件覆盖整个窗口。Wry 的 macOS 坐标是视图点，Windows 坐标是物理像素。
      const scale = document.body.dataset.platform === "macos" ? 1 : window.devicePixelRatio;
      const { x, y } = payload.position;
      const inside = zone.current?.contains(document.elementFromPoint(x / scale, y / scale));
      setDragging(!!inside && payload.type !== "drop");
      if (inside && payload.type === "drop") void selectFile(payload.paths);
    }).catch(() => undefined); // 注册失败时仍可点击选择文件。
    return () => {
      disposed = true;
      void listener.then(stop => stop?.());
    };
  }, [selectFile]);

  const replace = mode === "replace";
  const snoopNothingNew = preview?.source === "snoop" && total(preview.summary.additions) === 0;
  const taiNothingNew = preview?.source === "tai"
    && preview.summary.added + preview.summary.updated === 0;
  const nothingNew = !!(snoopNothingNew || taiNothingNew);

  function resetPreview() {
    if (busy) return;
    setPreview(undefined);
    setError(undefined);
  }

  function chooseSource(next: ImportSource) {
    if (preview || busy || next === source) return;
    setSource(next);
    setPreview(undefined);
    setError(undefined);
  }

  function chooseTimezone(next: string) {
    if (preview || busy || next === timezone) return;
    setTimezone(next);
    setPreview(undefined);
    setError(undefined);
  }

  async function importDatabase() {
    if (!preview || pending.current || nothingNew) return;
    pending.current = true;
    setBusy("importing");
    setError(undefined);
    try {
      if (preview.source === "tai") {
        const result = await invoke<TaiImportSummary>("merge_tai_database", {
          path: preview.path,
          timezone: preview.timezone,
          fingerprint: preview.summary.fingerprint,
        });
        onMerged(result.added + result.updated);
      } else {
        const args = { path: preview.path, fingerprint: preview.summary.fingerprint };
        if (replace) {
          // 暂存成功后由后端发起重启，期间不再接受其他文件。
          await invoke("stage_database_import", args);
        } else {
          const added = await invoke<ImportCounts>("merge_database", args);
          onMerged(total(added));
        }
      }
    } catch (err) {
      pending.current = false;
      setBusy(undefined);
      setError(typeof err === "string" ? featureText(err) : tr("导入失败，请检查文件后重试"));
    }
  }

  const importing = busy === "importing";
  const sourceLocked = !!busy || !!preview;
  return (
    <Modal className="import-dialog" titleId="import-title" busy={importing} onDismiss={onClose}>
      {dismiss => <>
        <header className="modal-head">
          <h2 className="modal-title" id="import-title">{tr("导入数据")}</h2>
          <ModalClose onClick={dismiss} disabled={importing} />
        </header>
        <div className="import-body modal-scroll scroll-area">
          <fieldset className="import-sources" disabled={sourceLocked}>
            <legend>{tr("来源应用")}</legend>
            <label>
              <img src={snoopIcon} width={28} height={28} alt="" draggable={false} />Snoop
              <input type="radio" name="import-source" value="snoop" checked={source === "snoop"}
                onChange={() => chooseSource("snoop")} />
            </label>
            <label>
              <LayoutGrid size={22} aria-hidden /><span>Tai</span>
              <span className="pref-experimental-tag">{tr("实验性")}</span>
              <input type="radio" name="import-source" value="tai" checked={source === "tai"}
                onChange={() => chooseSource("tai")} />
            </label>
          </fieldset>
          {source === "tai" && <div className="import-timezone">
            <label htmlFor="tai-timezone">{tr("来源时区")}</label>
            <select id="tai-timezone" disabled={sourceLocked} value={timezone}
              onChange={event => chooseTimezone(event.target.value)}>
              {timezoneOptions.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
            <small>{tr("默认使用当前系统时区")}</small>
          </div>}
          {preview && <button type="button" className="import-change" disabled={!!busy} onClick={resetPreview}>
            {tr("更改来源或时区")}
          </button>}
          <button type="button" ref={zone} className="import-dropzone" data-dragging={dragging}
            data-initial-focus disabled={!!busy} onClick={() => void selectFile()}>
            {preview ? <>
              {preview.source === "snoop"
                ? <img src={snoopIcon} width={30} height={30} alt="Snoop" draggable={false} />
                : <LayoutGrid size={25} aria-hidden />}
              <span className="import-file" title={preview.path}>
                <strong>{fileName(preview.path)}</strong>
                <span>{formatBytes(preview.summary.size_bytes)}</span>
              </span>
              <span>{tr("重新选择文件")}</span>
            </> : busy === "checking" ? <>
              <LoaderCircle className="modal-spin" size={26} aria-hidden />
              <strong role="status">{tr("正在检查文件…")}</strong>
            </> : source === "tai" ? <>
              <LayoutGrid size={29} aria-hidden />
              <strong>{tr("请先退出 Tai，再选择 Data/data.db")}</strong>
              <span>{tr("仅导入应用时长，不导入分类、网站和键鼠，也不会还原真实会话。")}</span>
            </> : <>
              <FileUp size={29} aria-hidden />
              <strong>{tr("点击选择文件，或将文件拖到这里")}</strong>
              <span>{tr("只支持 Snoop 导出的未加密 SQLite 文件。")}</span>
            </>}
          </button>
          {preview?.source === "snoop" && <>
            <Choices<ImportMode> label={tr("导入方式")} value={mode} disabled={!!busy}
              options={[{ id: "merge", label: tr("增量合并") }, { id: "replace", label: tr("完整替换") }]}
              onChange={next => { setMode(next); setError(undefined); }} />
            <div className="import-preview" role="status">
              {replace ? (
                <p className="import-warning"><AlertTriangle size={16} aria-hidden />
                  {tr("重启后，Snoop 会先备份当前数据库，再用导入的数据替换它并重新加密。两份数据不会合并。")}
                </p>
              ) : <p>{snoopNothingNew ? tr("没有可新增的数据") : tr("只补充缺少的记录，已有记录以本地为准。合并后无需重启。")}</p>}
              <SnoopImportPreview summary={preview.summary} replace={replace} />
            </div>
          </>}
          {preview?.source === "tai" && <div className="import-preview" role="status">
            <p>{taiNothingNew
              ? tr("没有可导入的新应用时长")
              : tr("仅导入应用时长；分类、网站和键鼠数据不会导入，也不会还原真实会话。")}</p>
            <TaiImportPreview summary={preview.summary} timezone={preview.timezone} />
          </div>}
        </div>
        {error && <div className="modal-error" role="alert">{error}</div>}
        {preview && <footer className="modal-actions">
          <button type="button" className="modal-btn" disabled={!!busy} onClick={dismiss}>{tr("取消")}</button>
          <button type="button" className="modal-btn" data-action={preview.source === "snoop" && replace ? "danger" : "primary"}
            disabled={!!busy || nothingNew} onClick={importDatabase}>
            {importing ? tr("导入中…") : preview.source === "snoop" && replace ? tr("导入并重启") : tr("确认合并")}
          </button>
        </footer>}
      </>}
    </Modal>
  );
}

function SnoopImportPreview({ summary, replace }: { summary: ImportSummary; replace: boolean }) {
  const rows: [keyof ImportCounts, string][] = [
    ["activity_rows", tr("活动记录")], ["key_detail_rows", tr("按键明细")],
    ["heartbeat_rows", tr("心跳记录")], ["report_rows", tr("报告")],
    ["category_rows", tr("分类目录")], ["assignment_rows", tr("应用归类")],
    ["ai_audit_rows", tr("AI 调用记录")], ["unmapped_rows", tr("未识别按键")],
  ];
  if ((summary.imported_usage_rows ?? 0) > 0) rows.push(["imported_usage_rows", tr("外部应用时长")]);
  const format = new Intl.NumberFormat(getLocale());
  return <>
    <table>
      <thead><tr>
        <th scope="col">{tr("导入预览")}</th><th scope="col">{tr("文件记录")}</th>
        {!replace && <><th scope="col">{tr("新增")}</th><th scope="col">{tr("跳过")}</th></>}
      </tr></thead>
      <tbody>{rows.map(([key, label]) => {
        const fileCount = summary[key] ?? 0;
        const added = summary.additions[key] ?? 0;
        return <tr key={key}>
          <th scope="row">{label}</th><td>{format.format(fileCount)}</td>
          {!replace && <>
            <td className="import-added">{format.format(added)}</td>
            <td>{format.format(fileCount - added)}</td>
          </>}
        </tr>;
      })}</tbody>
    </table>
    <p>{summary.compatibility === "versioned"
      ? tr("Snoop {0} · 导出格式 v{1} · 结构版本 {2}", summary.source_app_version ?? "?", summary.format_version ?? "?", summary.schema_version)
      : tr("旧版导出 · 兼容模式 · 结构版本 {0}", summary.schema_version)}</p>
  </>;
}

function TaiImportPreview({ summary, timezone }: { summary: TaiImportSummary; timezone: string }) {
  const format = new Intl.NumberFormat(getLocale());
  const rows: [string, string | number, boolean?][] = [
    [tr("文件日期"), `${summary.first_date} – ${summary.last_date}`],
    [tr("应用数量"), summary.app_count],
    [tr("有效应用时长"), formatDuration(summary.duration_ms)],
    [tr("小时记录"), summary.hourly_rows],
    [tr("日记录"), summary.daily_rows],
    [tr("无效记录"), summary.invalid_rows],
    [tr("网站记录（不导入）"), summary.web_rows],
    [tr("新增记录"), summary.added, true],
    [tr("更新记录"), summary.updated, true],
    [tr("重复记录"), summary.duplicates],
    [tr("与本地重叠，已跳过"), summary.overlaps],
  ];
  return <>
    <table>
      <thead><tr><th scope="col">{tr("导入预览")}</th><th scope="col">{tr("数值")}</th></tr></thead>
      <tbody>{rows.map(([label, value, highlighted]) => <tr key={label}>
        <th scope="row">{label}</th>
        <td className={highlighted ? "import-added" : undefined}>
          {typeof value === "number" ? format.format(value) : value}
        </td>
      </tr>)}</tbody>
    </table>
    <p>{tr("Tai {0} · 来源时区 {1}", `${summary.first_date} – ${summary.last_date}`, timezone)}</p>
  </>;
}
