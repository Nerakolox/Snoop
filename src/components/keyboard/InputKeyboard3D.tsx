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
    // WebView2 隐藏后会立即休眠。事件返回前卸载场景，避免 GPU 清理被暂停。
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
