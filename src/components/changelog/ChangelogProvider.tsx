/**
 * 更新日志弹窗的全局入口。
 *
 * 为什么要有 Provider，而不是让设置页自己渲染弹窗：
 *   1. 入口不该只有一处。今天挂在设置页版本号旁边，将来托盘菜单、关于页、
 *      更新成功的提示条都可能要开同一个弹窗。挂在 App 根部，谁调用都行。
 *   2. 弹窗只有一份实例，未读标记（红点）的状态也只有一份，不会出现两个入口
 *      各算一套「看过没有」。
 *
 * 数据加载也在这里做：挂载即预拉一次，等用户点开时内容已经在手里，
 * 弹窗不转圈。拉取失败会安静地退回本地缓存/种子，见 source.ts。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ChangelogDialog from "./ChangelogDialog";
import { useStartupModal } from "../shared/startupModals";
import {
  hasUnseenRelease,
  hasUnseenVersion,
  loadChangelog,
  markChangelogSeen,
  markVersionSeen,
  useChangelog,
} from "../../changelog/source";
import { LAST_RUN_KEY, loadAppVersion } from "../../changelog/appVersion";
import { compareVersions } from "../../changelog/version";
import { useFeatureGuide } from "../onboarding/FeatureGuideProvider";
import { readFirstRunStage } from "../onboarding/firstRun";

interface ChangelogDialogApi {
  /** 打开弹窗。打开的瞬间即标记为已读，红点随之消失。 */
  open: () => void;
  /** 是否存在未被查看过的更新条目。入口据此显示红点。 */
  hasUnseen: boolean;
  /** 开发预览：按启动时的延迟自动弹一次，不改升级和已读记录。 */
  previewUpgrade: () => void;
}

const ChangelogDialogCtx = createContext<ChangelogDialogApi | null>(null);

export function ChangelogProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<"history" | "upgrade" | "preview" | null>(null);
  const showUpgrade = useStartupModal("changelog", mode === "upgrade" || mode === "preview");
  const [appVersion, setAppVersion] = useState("");
  const snapshot = useChangelog();
  const { releaseHighlight, previewReleaseHighlight } = useFeatureGuide();

  // 挂载即预拉：弹窗点开就是内容，没有「正在加载」这一步
  useEffect(() => {
    void loadChangelog();
    void loadAppVersion().then(setAppVersion);
  }, []);

  const [seenVersion, setSeenVersion] = useState<string | null>(null);

  const hasUnseen = useMemo(() => {
    if (!snapshot) return false;
    const newest = snapshot.data.releases[0];
    if (!newest) return false;
    // 本次会话里已经点开过：立刻消红点，不等下次读取 localStorage
    if (seenVersion !== null) return newest.version !== seenVersion;
    return hasUnseenRelease(snapshot.data);
  }, [snapshot, seenVersion]);

  // 手动打开完整日志时，撤回还在排队的升级提示。
  const open = useCallback(() => {
    setMode("history");
    if (snapshot) {
      const newest = snapshot.data.releases[0];
      if (newest) {
        markChangelogSeen(snapshot.data);
        setSeenVersion(newest.version);
      }
    }
  }, [snapshot]);

  const previewUpgrade = useCallback(() => setMode("preview"), []);

  // ─── 升级后自动弹一次 ──────────────────────────────────────────────────────
  //
  // 判断依据是「上次运行版本」而不是「上次看过日志」：用户可能只是重开应用，
  // 不该每开一次就弹一遍；而升到新版本时，哪怕红点还在，也应该主动把内容
  // 送到眼前。首次使用先走引导，不额外弹更新日志。
  // 启动时就判断，避免日志加载较慢、用户已结束引导时误弹。
  const [firstRun] = useState(() => readFirstRunStage() === "tour");
  const autoEvaluated = useRef(false);
  const hasCurrent = !!appVersion && snapshot?.data.releases.some(
    r => compareVersions(r.version, appVersion) === 0,
  );

  useEffect(() => {
    if (autoEvaluated.current || !appVersion || !snapshot) return;
    const data = snapshot.data;
    if (data.releases.length === 0) return; // 内容还没到手，等下一次 snapshot

    autoEvaluated.current = true;

    let lastRun: string | null = null;
    try {
      lastRun = localStorage.getItem(LAST_RUN_KEY);
    } catch {
      // 读不到就当首次运行
    }
    try {
      // 先记下本次运行版本：无论弹不弹，同一版本都不该因崩溃重启再弹一次
      localStorage.setItem(LAST_RUN_KEY, appVersion);
    } catch {
      // 写不进去最多下次多弹一次，不影响功能
    }

    if (firstRun) return;
    if (lastRun !== null && compareVersions(appVersion, lastRun) <= 0) return;

    // 日志里必须真有当前这一版；拿旧内容冒充「新版」不如不弹
    // 更新前可能在旧版本里点开日志看过这一版了（云端日志常比安装包先上线）
    if (!hasCurrent || !hasUnseenVersion(appVersion)) return;

    setMode(current => current ?? "upgrade");
  }, [appVersion, snapshot, firstRun, hasCurrent]);

  useEffect(() => {
    // 真正展示时才标为已读，且不吞掉云端提前写好的下一版。
    if (!showUpgrade || mode !== "upgrade") return;
    markVersionSeen(appVersion);
    setSeenVersion(appVersion);
  }, [showUpgrade, mode, appVersion]);

  const api = useMemo<ChangelogDialogApi>(
    () => ({ open, hasUnseen, previewUpgrade }),
    [open, hasUnseen, previewUpgrade],
  );

  // 开发构建可能尚无对应日志。只有手动预览可以借用最新条目。
  const singleVersion = mode === "preview" && !hasCurrent ? snapshot?.data.releases[0]?.version : appVersion;

  return (
    <ChangelogDialogCtx.Provider value={api}>
      {children}
      {(mode === "history" || showUpgrade) && (
        <ChangelogDialog
          appVersion={appVersion}
          onlyVersion={showUpgrade ? singleVersion || null : null}
          releaseHighlight={mode === "preview" ? previewReleaseHighlight : mode === "upgrade" ? releaseHighlight : null}
          onClose={() => setMode(null)}
        />
      )}
    </ChangelogDialogCtx.Provider>
  );
}

export function useChangelogDialog(): ChangelogDialogApi {
  const v = useContext(ChangelogDialogCtx);
  if (!v) throw new Error("useChangelogDialog 必须在 ChangelogProvider 内使用");
  return v;
}
