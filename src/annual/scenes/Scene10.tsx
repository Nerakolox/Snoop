// Scene 10: 年度明信片与年度全览，共用预览与导出

import { tr } from "../../i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { ArrowUp, CalendarDays, Check, Copy, Download, HelpCircle, Image, LayoutGrid, Moon, Pencil, Sun } from "lucide-react";
import type { AnnualView, AnnualIcons } from "../types";
import { Poster, type PosterTheme } from "../poster/Poster";
import { captureNodeAsPng } from "../../report/export";
import { saveReportPng } from "../../report/client";
import posterCss from "../poster/poster.css?inline";
import { Postcard } from "../poster/Postcard";
import { PostcardArt } from "../poster/PostcardArt";
import { Skyline } from "../poster/Skyline";
import { buildStories, type Story } from "../poster/stories";
import "../poster/postcard.css";
import postcardCss from "../poster/postcard.css?inline";
import "./share.css";

interface Props { view: AnnualView; icons: AnnualIcons; preview?: boolean; onRestart: () => void }

const EXPORT_WIDTH = 1080;
const EXPORT_FONT = EXPORT_WIDTH / 44.4; // ≈ 24.3243px

export function Scene10({ view, icons, preview, onRestart }: Props) {
  const stories = useMemo(() => buildStories(view.data), [view.data]);
  const [selected, setSelected] = useState<Story["id"] | "summary">(() =>
    preview && new URLSearchParams(location.search).get("card") === "summary" ? "summary" : stories[0].id
  );
  const story = stories.find((item) => item.id === selected);
  const [paper, setPaper] = useState<PosterTheme>();
  const { night, base_apps, hero_apps } = view.data;
  const summaryTheme = night.peak_hour >= 18 || night.peak_hour < 6 ? "dusk" : "warm";
  const theme = paper ?? story?.theme ?? summaryTheme;
  const [showApps, setShowApps] = useState(false);
  const hasApps = base_apps.length + hero_apps.length > 0;
  const [quiz, setQuiz] = useState(false);
  const [notes, setNotes] = useState<Partial<Record<Story["id"], string>>>({});
  const note = story ? notes[story.id] ?? story.note : "";
  const guessing = quiz && !!story?.quiz;
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState<"save" | "copy" | null>(null);
  const exportRef = useRef<HTMLDivElement>(null);

  const toastTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const flash = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2600);
  };

  const capture = async (): Promise<string | null> => {
    const node = exportRef.current;
    if (!node) return null;
    const height = Math.max(node.offsetHeight, Math.round(EXPORT_WIDTH * 1.5));
    return captureNodeAsPng(node, EXPORT_WIDTH, height, story ? postcardCss : posterCss);
  };

  const handleSave = async () => {
    if (busy) return;
    setBusy("save");
    setToast("");
    try {
      const b64 = await capture();
      if (!b64) {
        flash(tr("海报还没准备好，稍后再试"));
        return;
      }
      const suffix = story ? `${story.label}-${guessing ? tr("猜猜看") : tr("明信片")}`
        : showApps ? tr("年度全览-常用应用") : tr("年度全览-活跃日历");
      const name = `Snoop-${view.year}-${suffix}.png`;
      if (preview && !isTauri()) {
        const link = document.createElement("a");
        link.href = `data:image/png;base64,${b64}`;
        link.download = name;
        link.click();
        flash(tr("已开始下载"));
        return;
      }
      const path = await saveReportPng(b64, name);
      flash(path ? tr("已保存到本地") : tr("已取消保存"));
    } catch (e) {
      flash(tr("保存失败：{0}", String(e)));
    } finally {
      setBusy(null);
    }
  };

  const handleCopy = async () => {
    if (busy) return;
    setBusy("copy");
    setToast("");
    try {
      const b64 = await capture();
      if (!b64) {
        flash(tr("海报还没准备好，稍后再试"));
        return;
      }
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "image/png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      flash(tr("已复制到剪贴板"));
    } catch {
      // WebView2 某些版本不支持图片剪贴板，退回保存
      flash(tr("当前环境不支持复制图片，请改用「保存图片」"));
    } finally {
      setBusy(null);
    }
  };

  const print = (exporting: boolean) => {
    const props = {
      ref: exporting ? exportRef : undefined,
      fontSize: exporting ? EXPORT_FONT : undefined,
      theme,
    };
    return story
      ? <Postcard {...props} story={story} year={view.year} guessing={guessing} note={note} />
      : <Poster {...props} view={view} icons={icons} preview={preview} showApps={showApps} />;
  };
  const select = (id: typeof selected) => {
    setSelected(id);
    setToast("");
  };

  return (
    <section className="scene" id="scene-10" data-rail={tr("分享")}>
      <div className="share-layout">
        <div className="share-preview">
          <div key={`${selected}-${theme}-${guessing}-${showApps}`} className="share-print">
            {print(false)}
          </div>
        </div>
        <div className="poster-side">
          <div className="whisper-time">{view.year} {tr("· 年度明信片")}</div>
          <h2 className="share-heading">{tr("哪张最像你？")}</h2>

          <div className="story-picker" role="group" aria-label={tr("分享内容")}>
            {stories.map((item) => (
              <button key={item.id} type="button" className="story-opt" disabled={!!busy}
                onClick={() => select(item.id)} aria-pressed={selected === item.id}>
                <span><PostcardArt id={item.id} theme={item.theme} small /></span>
                {item.label}
              </button>
            ))}
            <button type="button" className="story-opt" disabled={!!busy} onClick={() => select("summary")}
              aria-pressed={!story}>
              <span><Skyline night={night} theme={summaryTheme} small /></span>
              {tr("年度全览")}
            </button>
          </div>

          <div className="share-options">
            {story ? (
              <div className="share-mode" role="group" aria-label={tr("分享方式")}>
                <button type="button" disabled={!!busy} aria-pressed={!guessing}
                  onClick={() => { setQuiz(false); setToast(""); }}>
                  <Image size={16} />{tr("直接晒图")}
                </button>
                {story.quiz && (
                  <button type="button" disabled={!!busy} aria-pressed={guessing}
                    onClick={() => { setQuiz(true); setToast(""); }}>
                    <HelpCircle size={16} />{tr("让朋友猜")}
                  </button>
                )}
              </div>
            ) : (
              <div className="share-mode" role="group" aria-label={tr("全览内容")}>
                <button type="button" disabled={!!busy} aria-pressed={!showApps}
                  onClick={() => { setShowApps(false); setToast(""); }}>
                  <CalendarDays size={16} />{tr("活跃日历")}
                </button>
                {hasApps && (
                  <button type="button" disabled={!!busy} aria-pressed={showApps}
                    onClick={() => { setShowApps(true); setToast(""); }}>
                    <LayoutGrid size={16} />{tr("常用应用")}
                  </button>
                )}
              </div>
            )}
            <div className="paper-picker" role="group" aria-label={tr("海报纸色")}>
              {(["warm", "dusk"] as const).map((option) => (
                <button
                  key={option} type="button" disabled={!!busy} aria-pressed={theme === option}
                  title={option === "warm" ? tr("暖纸") : tr("入夜")}
                  aria-label={option === "warm" ? tr("暖纸") : tr("入夜")}
                  className={`paper-opt paper-${option}`}
                  onClick={() => { setPaper(option); setToast(""); }}
                >
                  {option === "warm" ? <Sun size={17} /> : <Moon size={16} />}
                </button>
              ))}
            </div>
          </div>
          {story && !guessing ? (
            <label className="share-note">
              <Pencil size={14} /> {tr("留一句")}
              <input type="text" value={note} maxLength={16} placeholder={tr("写在明信片下方")} disabled={!!busy}
                onChange={event => { setNotes({ ...notes, [story.id]: event.target.value }); setToast(""); }}
                onKeyDown={event => {
                  if (event.key !== "Tab") event.stopPropagation();
                  if (!event.nativeEvent.isComposing && (event.key === "Enter" || event.key === "Escape")) event.currentTarget.blur();
                }}
              />
            </label>
          ) : (
            <p className="share-desc" aria-live="polite">
              {guessing ? tr("先发这道题。等朋友选好，再切回「直接晒图」揭晓答案。")
                : showApps ? tr("这张图会展示常用应用的名称和图标，发送前请确认。")
                : tr("一小时一栋楼，金色那栋是你最活跃的时段。")}
            </p>
          )}
          <div className="share-actions" aria-busy={!!busy}>
            <button type="button" className="btn-warm" onClick={handleCopy} disabled={!!busy}>
              {toast === tr("已复制到剪贴板") ? <Check size={16} /> : <Copy size={16} />}
              {busy === "copy" ? tr("复制中…") : guessing ? tr("复制题目") : tr("复制图片")}
            </button>
            <button type="button" className="btn-quiet" onClick={handleSave} disabled={!!busy}>
              <Download size={16} />{busy === "save" ? tr("保存中…") : tr("保存图片")}
            </button>
          </div>
          <div className="share-foot">
            <button type="button" className="restart-book" onClick={onRestart}>
              <ArrowUp size={14} /> {tr("回到封面")}
            </button>
            <div className="copy-toast" role="status">{toast || ((story || !showApps) && <span>{tr("已隐藏应用列表")}</span>)}</div>
          </div>
        </div>
      </div>
      <div className="share-export-host" aria-hidden="true">{print(true)}</div>
    </section>
  );
}
