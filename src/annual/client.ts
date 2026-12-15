// 年报 Tauri 命令封装

import { invoke } from "@tauri-apps/api/core";
import type { AnnualView } from "./types";

export async function getAnnualReport(year: number): Promise<AnnualView | null> {
  return invoke<AnnualView | null>("get_annual_report", { year });
}

export async function sealAnnualReport(year: number): Promise<AnnualView> {
  return invoke<AnnualView>("seal_annual_report", { year });
}

// 快速合上再打开时复用正在进行的全库聚合；完成后下次预览仍实时读取。
const previews = new Map<number, Promise<AnnualView>>();
export function previewAnnualReport(year: number): Promise<AnnualView> {
  const pending = previews.get(year);
  if (pending) return pending;
  const request = invoke<AnnualView>("dev_preview_annual_report", { year })
    .finally(() => previews.delete(year));
  previews.set(year, request);
  return request;
}
