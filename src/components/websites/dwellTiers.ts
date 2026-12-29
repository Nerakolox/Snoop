import { tr } from "../../i18n";
import type { DwellTier, WebsiteDwellSummary } from "../../data/browserFusion";

export const TIERS: DwellTier[] = ["glance", "sit", "deep"];

export function describeTier(tier: DwellTier, dwell?: WebsiteDwellSummary) {
  if (tier === "glance") {
    return { name: tr("一瞥"), hint: tr("不到 5 分钟"), ms: dwell?.glanceMs ?? 0, count: dwell?.glanceCount ?? 0 };
  }
  if (tier === "sit") {
    return { name: tr("小坐"), hint: tr("5 到 20 分钟"), ms: dwell?.sitMs ?? 0, count: dwell?.sitCount ?? 0 };
  }
  return { name: tr("长留"), hint: tr("20 分钟以上"), ms: dwell?.deepMs ?? 0, count: dwell?.deepCount ?? 0 };
}
