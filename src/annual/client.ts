// 年报 Tauri 命令封装

import { invoke } from "@tauri-apps/api/core";
import type { AnnualView, AnnualUnlockStatus } from "./types";

export async function checkAnnualUnlockStatus(
  year: number
): Promise<AnnualUnlockStatus> {
  try {
    await invoke<string>("annual_unlock_status", { year });
    return { status: "unlocked" };
  } catch (err) {
    const msg = String(err);
    if (msg.startsWith("locked:")) {
      const parts = msg.split("|");
      return {
        status: "locked",
        reason: parts[0].substring(7),
        unlock_at_ms: parseInt(parts[1] || "0", 10),
      };
    } else if (msg.startsWith("offline:")) {
      return {
        status: "offline",
        reason: msg.substring(8),
      };
    }
    throw err;
  }
}

export async function getAnnualReport(year: number): Promise<AnnualView> {
  return await invoke<AnnualView>("get_annual_report", { year });
}

export async function sealAnnualReport(year: number): Promise<void> {
  await invoke("seal_annual_report", { year });
}

export async function devResetAnnualReport(year: number): Promise<void> {
  await invoke("dev_reset_annual_report", { year });
}
