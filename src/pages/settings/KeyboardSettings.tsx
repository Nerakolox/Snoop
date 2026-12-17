import { tr, getLocale } from "../../i18n";
import { useEffect, useState } from "react";
import { ArrowLeftRight, ArrowUpDown, Box, Keyboard, PanelsTopLeft, Trash2 } from "lucide-react";
import KLELayoutPicker, { getSavedLayout, saveLayout } from "../../components/KLELayoutPicker";
import SettingsDialog from "../../components/SettingsDialog";
import { useToast } from "../../components/shared/Toast";
import { clearUnmappedKeys, fetchUnmappedKeys } from "../../data/client";
import type { UnmappedKey } from "../../data/types";
import { Choices, Row, Switch } from "./Controls";

export default function KeyboardSettings() {
  const [layout, setLayout] = useState(getSavedLayout);
  const [mode, setMode] = useState<"2d" | "3d">(() => localStorage.getItem("kb_render_mode") === "3d" ? "3d" : "2d");
  const [invertX, setInvertX] = useState(() => localStorage.getItem("kb3d_invert_drag_x") === "true");
  const [invertY, setInvertY] = useState(() => localStorage.getItem("kb3d_invert_drag_y") === "true");
  const [unmapped, setUnmapped] = useState<UnmappedKey[] | null>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let current = true;
    fetchUnmappedKeys().then(data => { if (current) setUnmapped(data); })
      .catch(() => { if (current) setUnmapped(null); });
    return () => { current = false; };
  }, []);

  function changeLayout(id: string) {
    setLayout(id);
    saveLayout(id);
    window.dispatchEvent(new CustomEvent("kle-layout-change", { detail: id }));
  }

  function changeMode(value: "2d" | "3d") {
    setMode(value);
    localStorage.setItem("kb_render_mode", value);
    window.dispatchEvent(new CustomEvent("kb-render-mode-change", { detail: value }));
  }

  function invert(axis: "x" | "y", value: boolean) {
    if (axis === "x") setInvertX(value);
    else setInvertY(value);
    localStorage.setItem(`kb3d_invert_drag_${axis}`, String(value));
    window.dispatchEvent(new CustomEvent(`kb3d-invert-drag-${axis}-change`, { detail: value }));
  }

  async function clear() {
    setConfirm(false);
    setBusy(true);
    try {
      await clearUnmappedKeys();
      setUnmapped([]);
      toast.show({ message: tr("已清除未识别按键记录") });
    } catch {
      toast.show({ message: tr("清除失败，请重试") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div data-render={mode}>
        <KLELayoutPicker value={layout} onChange={changeLayout} />
      </div>
      <div className="pref-columns">
        <section className="pref-card pref-render">
          <h2>{tr("键盘热力图")}</h2>
          <p>{tr("配列和渲染模式会同步到「输入」页。")}</p>
          <Choices<"2d" | "3d"> label={tr("渲染模式")} value={mode} onChange={changeMode}
            options={[
              { id: "2d", label: tr("平面"), icon: PanelsTopLeft },
              { id: "3d", label: "3D", icon: Box },
            ]} />
          <div className="pref-drag" inert={mode !== "3d"}>
            <div>
              <Row title={tr("翻转上下拖拽")} icon={ArrowUpDown}>
                <Switch label={tr("翻转上下拖拽")} checked={invertX} onChange={v => invert("x", v)} />
              </Row>
              <Row title={tr("翻转左右拖拽")} icon={ArrowLeftRight}>
                <Switch label={tr("翻转左右拖拽")} checked={invertY} onChange={v => invert("y", v)} />
              </Row>
            </div>
          </div>
        </section>
        <section className="pref-card pref-unmapped">
          <div className="pref-heading">
            <h2>{tr("未识别按键")}</h2>
            {!!unmapped?.length && (
              <button className="pref-link" disabled={busy} onClick={() => setConfirm(true)}>
                <Trash2 size={14} />{tr("清除")}
              </button>
            )}
          </div>
          <p>{tr("无法映射到标准键位的媒体键、Fn 和厂商专用键只在这里计数，不计入热力图。")}</p>
          {unmapped?.length ? (
            <>
              <strong>{tr("共")} {unmapped.reduce((total, key) => total + key.count, 0).toLocaleString(getLocale())} {tr("次")}</strong>
              <ul className="scroll-area">
                {unmapped.map(key => <li key={key.raw_value}>{key.raw_value}<b>{key.count.toLocaleString(getLocale())}</b></li>)}
              </ul>
            </>
          ) : (
            <div className="pref-empty" role="status"><Keyboard size={25} />
              {unmapped === null ? tr("读取失败") : unmapped ? tr("暂无未识别按键") : tr("正在读取…")}
            </div>
          )}
        </section>
      </div>
      {confirm && (
        <SettingsDialog title={tr("清除未识别按键记录？")} icon={Trash2} confirm={tr("确认清除")} danger
          onConfirm={clear} onCancel={() => setConfirm(false)}>
          {tr("所有未识别按键的计数都会归零。其他键鼠统计会保留。")}
        </SettingsDialog>
      )}
    </>
  );
}
