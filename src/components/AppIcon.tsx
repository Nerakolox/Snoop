import { memo, useEffect, useState } from "react";
import snoopIcon from "../assets/snoop-icon-64.png";
import {
  SNOOP_BUNDLE_ID,
  cachedAppIcon,
  getAppIconVersion,
  loadAppIcon,
  useAppIconVersion,
} from "../data/appIcons";

export { resetAppIconCache } from "../data/appIcons";

type Props = {
  bundleId: string;
  appName: string;
  size?: number;
  className?: string;
  /** 取不到图标时改用中性色首字母占位（分类柜的图标网格用），而不是按名字哈希出的主题色。 */
  neutralFallback?: boolean;
};

export default memo(function AppIcon({ bundleId, appName, size = 20, className = "", neutralFallback = false }: Props) {
  const isSelf = bundleId === SNOOP_BUNDLE_ID;
  const version = useAppIconVersion();
  const [resolved, setResolved] = useState(() => ({ bundleId, version, icon: cachedAppIcon(bundleId) }));
  const cached = cachedAppIcon(bundleId);
  const iconData = resolved.bundleId === bundleId && resolved.version === version && resolved.icon !== undefined
    ? resolved.icon
    : cached;

  useEffect(() => {
    if (isSelf || iconData !== undefined) return;
    let cancelled = false;
    void loadAppIcon(bundleId).then((icon) => {
      if (!cancelled && getAppIconVersion() === version) {
        setResolved({ bundleId, version, icon });
      }
    });
    return () => { cancelled = true; };
  }, [bundleId, iconData, isSelf, version]);

  // 提取 App 名首字母作兜底
  const firstLetter = appName.charAt(0).toUpperCase() || "?";

  // 为首字母占位生成主题色
  const colorFromName = (name: string) => {
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
      hash = name.charCodeAt(i) + ((hash << 5) - hash);
    }
    const hue = Math.abs(hash) % 360;
    return `hsl(${hue}, 60%, 55%)`;
  };

  if (isSelf) {
    return (
      <img
        src={snoopIcon}
        alt={appName}
        className={`app-icon ${className}`}
        style={{
          width: size,
          height: size,
          borderRadius: "20%",
          objectFit: "contain",
        }}
      />
    );
  }

  if (iconData === undefined) {
    // 加载中占位：灰色圆角块
    return (
      <div
        className={`app-icon-placeholder ${className}`}
        style={{
          width: size,
          height: size,
          backgroundColor: "var(--color-border)",
          borderRadius: "20%",
        }}
      />
    );
  }

  if (iconData) {
    // 显示真实图标
    return (
      <img
        src={`data:image/png;base64,${iconData}`}
        alt={appName}
        className={`app-icon ${className}`}
        style={{
          width: size,
          height: size,
          borderRadius: "20%",
          objectFit: "contain",
        }}
      />
    );
  }

  // 兜底：首字母 + 主题色圆角块。分类柜要求中性色（不借分类色也不借名字哈希色），
  // 用中性 surface 底 + 次级文字，和「无图标」这个状态本身一样不表态。
  if (neutralFallback) {
    return (
      <div
        className={`app-icon-fallback is-neutral ${className}`}
        style={{
          width: size,
          height: size,
          backgroundColor: "var(--color-surface-2)",
          border: "1px solid var(--color-border)",
          borderRadius: "20%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--color-text-2)",
          fontSize: size * 0.5,
          fontWeight: 600,
          userSelect: "none",
        }}
      >
        {firstLetter}
      </div>
    );
  }

  return (
    <div
      className={`app-icon-fallback ${className}`}
      style={{
        width: size,
        height: size,
        backgroundColor: colorFromName(appName),
        borderRadius: "20%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "white",
        fontSize: size * 0.5,
        fontWeight: 600,
        userSelect: "none",
      }}
    >
      {firstLetter}
    </div>
  );
});
