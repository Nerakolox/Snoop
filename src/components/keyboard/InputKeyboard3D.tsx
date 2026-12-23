import { lazy, memo, Suspense, useLayoutEffect, useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { isTauri } from "@tauri-apps/api/core";
import { tr } from "../../i18n";

const Keyboard3D = memo(lazy(() => import("./Keyboard3D")));

export function usesWebView2Suspend() {
  return document.body.dataset.platform === "windows" && isTauri();
}

export default function InputKeyboard3D(props: ComponentProps<typeof Keyboard3D>) {
  const suspends = usesWebView2Suspend();
  const [hidden, setHidden] = useState(() => suspends && document.hidden);

  useLayoutEffect(() => {
    if (!suspends) return;
    // 短暂隐藏宿主时只暂停绘制。等 WebView2 真正隐藏再同步释放 GPU 资源。
    const syncVisibility = () => flushSync(() => setHidden(document.hidden));
    document.addEventListener("visibilitychange", syncVisibility);
    setHidden(document.hidden);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, [suspends]);

  const placeholder = <div className="kb-hero-placeholder" role="status">{tr("正在加载 3D 键盘…")}</div>;
  return hidden ? placeholder : (
    <Suspense fallback={placeholder}>
      <Keyboard3D {...props} />
    </Suspense>
  );
}
