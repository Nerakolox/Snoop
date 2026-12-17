import { tr } from "../../i18n";
import type { AiConfig, FeatureDecl, Tier } from "../../ai/types";

export const tiers = {
  T0: { get name() { return tr("仅限本机"); }, get detail() { return tr("使用本地模板，活动数据不外发"); } },
  T1: { get name() { return tr("匿名统计"); }, get detail() { return tr("仅发统计数字和应用代号"); } },
  T2: { get name() { return tr("包含应用名"); }, get detail() { return tr("允许发送统计数字和真实应用名"); } },
};

export function ceiling(config: AiConfig): keyof typeof tiers {
  return config.tier === "T3" ? "T2" : config.tier;
}

// 与 Rust 的 effective_tier 一致。授权标题不会自动提升低层级功能的权限。
export function allowed(feature: FeatureDecl, tier: Tier, titles: boolean) {
  if (feature.required_tier === "T3") return tier >= "T2" && titles;
  return tier >= feature.required_tier;
}

export function enabled(feature: FeatureDecl, config: AiConfig) {
  return config.enabled_features[feature.id] ?? feature.default_enabled;
}
