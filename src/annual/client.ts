// 年报 Tauri 命令封装

import { invoke } from "@tauri-apps/api/core";
import type { AnnualView, AnnualUnlockStatus } from "./types";

export async function checkAnnualUnlockStatus(
  year: number
): Promise<AnnualUnlockStatus> {
  return invoke<AnnualUnlockStatus>("annual_unlock_status", { year });
}

export async function getAnnualReport(year: number): Promise<AnnualView | null> {
  return invoke<AnnualView | null>("get_annual_report", { year });
}

export async function sealAnnualReport(year: number): Promise<AnnualView> {
  return invoke<AnnualView>("seal_annual_report", { year });
}

export async function previewAnnualReport(year: number): Promise<AnnualView> {
  return invoke<AnnualView>("dev_preview_annual_report", { year });
}
