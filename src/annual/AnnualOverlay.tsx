// 年报浮层容器（第一版骨架）

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { type AnnualView, type AnnualIcons } from "./types";
import { Cover } from "./scenes/Cover";
import "./annual.css";

interface AnnualOverlayProps {
  view: AnnualView;
  icons: AnnualIcons;
  onClose: () => void;
}

export function AnnualOverlay({ view, icons, onClose }: AnnualOverlayProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    document.body.classList.add("scroll-locked");

    return () => {
      document.body.classList.remove("scroll-locked");
    };
  }, []);

  if (!mounted) return null;

  const handleSeal = () => {
    // TODO: 调用封存命令
    console.log("封存年报");
  };

  const handleIgnore = () => {
    // TODO: 关闭浮层，导航到设置页
    console.log("查看忽略名单");
    onClose();
  };

  return createPortal(
    <div className="annual-overlay">
      <div className="annual-overlay-drag" data-tauri-drag-region>
        <button className="annual-overlay-close" onClick={onClose}>
          ✕
        </button>
      </div>

      <div className="annual-scroll-wrapper">
        <div className="annual-scroll-content">
          <div className="mood-canvas"></div>
          <div className="sun-wash"></div>
          <div className="night-wash"></div>
          <div className="paper-grain"></div>

          <main className="story-main">
            <Cover
              view={view}
              icons={icons}
              onSeal={handleSeal}
              onIgnore={handleIgnore}
            />
          </main>
        </div>
      </div>
    </div>,
    document.body
  );
}
