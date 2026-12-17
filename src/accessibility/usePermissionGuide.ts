import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { tr } from "../i18n";
import { useToast } from "../components/shared/Toast";

type Permission = "input_monitoring" | "accessibility";

export function usePermissionGuide() {
  const toast = useToast();
  const [opening, setOpening] = useState(false);

  async function openGuide(permission: Permission) {
    if (opening) return;
    setOpening(true);
    try {
      const hasBundle = await invoke<boolean>("open_input_permission_settings", {
        permission,
        title: permission === "input_monitoring"
          ? tr("将 Snoop 拖入「输入监控」列表并打开开关")
          : tr("将 Snoop 拖入「辅助功能」列表并打开开关"),
        hint: tr("更新后授权失效？先用「−」移除旧的 Snoop，再拖入。无法拖入时，点「+」手动添加。"),
      });
      if (!hasBundle) {
        toast.show({ message: tr("当前运行的是未打包版本，请在系统设置中手动添加。") });
      }
    } catch {
      toast.show({ message: tr("无法打开系统设置，请手动在「系统设置 › 隐私与安全性」中找到 Snoop 并授权") });
    } finally {
      setOpening(false);
    }
  }

  return { opening, openGuide };
}
