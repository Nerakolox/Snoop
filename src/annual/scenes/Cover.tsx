import { tr } from "../../i18n";
import { ArrowDown, BookOpen, LockKeyhole } from "lucide-react";
import windowArt from "../window.svg";

interface CoverProps {
  year: number;
  opened: boolean;
  loading: boolean;
  preview?: boolean;
  onSeal: () => void;
  onStart: () => void;
  sealing: boolean;
  error: string;
}

export function Cover({ year, opened, loading, preview, onSeal, onStart, sealing, error }: CoverProps) {
  return (
    <section className="scene" id="scene-0" data-rail={tr("封面")}>
      <div className="cover-spread">
        <div className="cover-copy">
          <div className="cover-edition">{tr("年度手账")} <span>ANNUAL EDITION</span></div>
          <h1 className="portal-year">{String(year).slice(0, -2)}<span>{String(year).slice(-2)}</span></h1>
          <p className="cover-sub">{tr("这一年亮起的屏幕，替你留了一本手账。")}</p>
          {opened || loading ? (
            <button type="button" className="scroll-cue" onClick={onStart} disabled={loading} aria-live="polite">
              <span><ArrowDown size={18} strokeWidth={1.6} /></span> {loading ? tr("正在整理这一年…") : tr("开始翻阅")}
            </button>
          ) : (
            <>
              {!preview && (
                <div className="seal-slip">
                  <div className="seal-slip-hd"><LockKeyhole size={14} /> {tr("封存前，请留意")}</div>
                  {tr("手账保存在本机，不含按键内容。活跃不足 14 天只会生成一枚短笺。")}<strong>{tr("封存后无法重新生成")}</strong>{tr("，之后的记录也不会补入。")}
                </div>
              )}
              <button type="button" className="btn-warm" onClick={onSeal} disabled={sealing}>
                <BookOpen size={16} />
                {preview ? tr("预览年度手账") : sealing ? tr("正在装订…") : tr("封存并翻开我的 {0}", year)}
              </button>
              {error && <p className="cover-error" role="alert">{error}</p>}
            </>
          )}
        </div>
        <img className="cover-art" src={windowArt} alt="" />
      </div>
    </section>
  );
}
