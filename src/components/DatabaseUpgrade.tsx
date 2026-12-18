import { invoke, isTauri } from "@tauri-apps/api/core";
import { LockKeyhole, ShieldCheck } from "lucide-react";
import type { Root } from "react-dom/client";
import { tr } from "../i18n";
import Modal from "./shared/Modal";

type Stage = "opening" | "encrypting" | "verifying" | "ready" | "failed";

export function DatabaseUpgrade({ verifying }: { verifying: boolean }) {
  const Icon = verifying ? ShieldCheck : LockKeyhole;
  return (
    <Modal className="database-upgrade" titleId="upgrade-title" descriptionId="upgrade-description"
      busy onDismiss={() => {}}>
      {() => <>
        <div className="upgrade-heading">
          <span className="upgrade-icon"><Icon size={22} aria-hidden /></span>
          <h2 className="modal-title" id="upgrade-title" role="status">
            {verifying ? tr("正在校验加密数据…") : tr("正在加密本地数据…")}
          </h2>
          <span aria-hidden>{verifying ? "2 / 2" : "1 / 2"}</span>
        </div>
        <p id="upgrade-description">{tr("本次升级只需执行一次。请保持 Snoop 运行，完成后会自动进入应用。")}</p>
        <div className="upgrade-track" aria-hidden />
      </>}
    </Modal>
  );
}

export async function waitForDatabase(root: Root): Promise<boolean> {
  if (!isTauri()) return true;
  let previous: Stage = "opening";
  try {
    while (true) {
      const stage: Stage = await invoke<Stage>("database_startup", { previous });
      if (stage === "ready") return true;
      if (stage === "failed") {
        root.render(null);
        return false;
      }
      root.render(<DatabaseUpgrade verifying={stage === "verifying"} />);
      previous = stage;
    }
  } catch (error) {
    console.error(error);
    root.render(<p role="alert">{tr("无法获取启动状态，请重新打开 Snoop。")}</p>);
    return false;
  }
}
