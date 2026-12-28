import type { Cost, SessionSource } from "./api";

export type CostUnit = "tokens" | "credits" | "usd";

export function formatPerformanceNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value < 0) return "—";
  if (value > 0 && value < 0.01) return "<0.01";
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export type PerformanceDurationUnit = "s" | "min" | "h";

/** Same two-decimal style as TTFT / tok/s, with a unit that stays readable. */
export function formatPerformanceDuration(ms: number | null | undefined): {
  value: string;
  unit: PerformanceDurationUnit;
} {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return { value: "—", unit: "s" };
  if (ms < 60_000) return { value: formatPerformanceNumber(ms / 1000), unit: "s" };
  if (ms < 3_600_000) return { value: formatPerformanceNumber(ms / 60_000), unit: "min" };
  return { value: formatPerformanceNumber(ms / 3_600_000), unit: "h" };
}

const relativeFormatter = new Intl.RelativeTimeFormat("zh-CN", {
  numeric: "auto",
});

function relativeTimeFormat(): Intl.RelativeTimeFormat {
  return relativeFormatter;
}

export function costValue(cost: Cost, unit: CostUnit): number | null {
  if (unit === "tokens") return cost.raw === 0 && cost.unmeasured ? null : cost.raw;
  if (unit === "credits") return cost.credits;
  return cost.usd;
}

function formatCreditsNumber(n: number): string {
  if (n === 0) return "0.0";
  const abs = Math.abs(n);
  if (abs < 0.05) {
    return n.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 3,
    });
  }
  if (abs < 1) {
    return n.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  return n.toLocaleString("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

function formatUsdNumber(n: number): string {
  if (n === 0) return "$0.00";
  const abs = Math.abs(n);
  if (abs < 0.005) {
    return `$${n.toLocaleString("en-US", {
      minimumFractionDigits: 3,
      maximumFractionDigits: 4,
    })}`;
  }
  if (abs < 0.01) {
    return `$${n.toLocaleString("en-US", {
      minimumFractionDigits: 3,
      maximumFractionDigits: 3,
    })}`;
  }
  return `$${n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatCost(cost: Cost, unit: CostUnit): string {
  const value = costValue(cost, unit);
  if (unit === "tokens") {
    if (value == null) return "—";
    return `${cost.unmeasured ? "≥ " : ""}${value.toLocaleString("en-US")}`;
  }
  if (value == null) return "—";
  if (unit === "credits") return formatCreditsNumber(value);
  return formatUsdNumber(value);
}

/** Full-precision tooltip so compact/rounded headlines stay auditable. */
export function formatCostTitle(cost: Cost, unit: CostUnit): string {
  const value = costValue(cost, unit);
  if (unit === "tokens") {
    return cost.unmeasured ? `已记录 ${cost.raw.toLocaleString("en-US")} tokens，另有 ${cost.unmeasured} 次调用用量未记录`
      : `${(value ?? 0).toLocaleString("en-US")} tokens`;
  }
  if (value == null) return "未定价";
  if (unit === "credits") {
    return `${value.toLocaleString("en-US", { maximumFractionDigits: 6 })} credits`;
  }
  return `$${value.toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
}

export function tokenIdentity(cost: Cost): { parts: number; ok: boolean } {
  const parts = cost.uncached_input + cost.cached_input + cost.output;
  return { parts, ok: parts === cost.raw };
}

export function formatUnitSuffix(unit: CostUnit): string {
  if (unit === "tokens") return "tokens";
  if (unit === "credits") return "credits";
  return "USD";
}

export function formatPercent(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return `${(0).toFixed(digits)}%`;
  const min = 10 ** -digits;
  if (Math.abs(n) < min) return `<${min.toFixed(digits)}%`;
  return `${n.toFixed(digits)}%`;
}

/** Largest-remainder percents so displayed slices sum to 100. */
export function allocatePercents(values: number[], digits = 1): number[] {
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (total === 0) return values.map(() => 0);
  const factor = 10 ** digits;
  const target = 100 * factor;
  const scaled = values.map((value) => (target * Math.max(0, value)) / total);
  const floored = scaled.map((value) => Math.floor(value + 1e-9));
  let remainder = target - floored.reduce((sum, value) => sum + value, 0);
  const order = scaled
    .map((value, index) => ({ index, frac: value - floored[index] }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  const out = floored.slice();
  for (let i = 0; remainder > 0 && order.length > 0; i += 1) {
    out[order[i % order.length].index] += 1;
    remainder -= 1;
  }
  return out.map((value) => value / factor);
}

export function headlineCostUnit(unit: CostUnit): CostUnit {
  return unit;
}

/** Other dimension for a dual KPI: tokens stay paired with credits. */
export function companionMoneyUnit(unit: CostUnit): CostUnit {
  return unit === "tokens" ? "credits" : "tokens";
}

export function unpricedNote(unpricedRaw: number): string {
  if (unpricedRaw <= 0) return "";
  return `另有 ${formatExactTokens(unpricedRaw)} tokens 未定价`;
}

export function unpricedRawFromTurns(
  turns: Array<{ cost: { raw: number; credits: number | null; usd?: number | null } }>,
): number {
  let raw = 0;
  for (const turn of turns) {
    if (turn.cost.credits == null && turn.cost.usd == null) raw += turn.cost.raw;
  }
  return raw;
}

export function wasteShare(
  waste: Cost,
  total: Cost,
  unit: CostUnit = "tokens",
): string {
  const totalValue = costValue(total, unit);
  const wasteValue = costValue(waste, unit);
  if (totalValue == null || wasteValue == null) {
    return unit === "tokens" ? formatPercent(0) : "—";
  }
  if (totalValue === 0) return formatPercent(0);
  return formatPercent((100 * wasteValue) / totalValue);
}

/**
 * Equal-window comparison. A change that rounds to 0% is not a direction;
 * the absolute difference stays visible so a small move is not an arrow.
 */
export function comparisonText(
  current: number | null,
  previous: number | null,
  label: string,
  formatAbsolute: (value: number) => string,
): { text: string; direction: "up" | "down" | "flat" } {
  if (current == null || previous == null || !(previous > 0)) {
    return { text: `较${label} —`, direction: "flat" };
  }
  const delta = ((current - previous) / previous) * 100;
  const rounded = Math.round(Math.abs(delta) * 10) / 10;
  const absolute = formatAbsolute(Math.abs(current - previous));
  if (rounded === 0) {
    return { text: `较${label} 持平 · ${absolute}`, direction: "flat" };
  }
  const direction = delta > 0 ? "up" : "down";
  const arrow = direction === "up" ? "▲" : "▼";
  return {
    text: `较${label} ${arrow} ${absolute}（${rounded.toFixed(1)}%）`,
    direction,
  };
}

export function cacheHitRatio(cost: Cost): number | null {
  const input = cost.uncached_input + cost.cached_input;
  if (input <= 0) return null;
  return cost.cached_input / input;
}

export function formatCompactTokens(n: number): string {
  // Thresholds sit where the rounded text would read 1000.0 of the lower unit.
  if (n >= 999_950_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 999_950) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  // Averages divide: a fraction of a token is noise, not precision.
  return Math.round(n).toLocaleString("en-US");
}

export function formatExactTokens(n: number): string {
  return n.toLocaleString("en-US");
}

export function formatCreditsLabel(n: number | null): string {
  if (n == null) return "—";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs < 1) return formatCreditsNumber(n);
  return n.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  });
}

export function formatChartNumber(
  n: number,
  metric: "usd" | "tokens" | "credits",
): string {
  if (metric === "tokens") return formatCompactTokens(n);
  if (metric === "credits") return formatCreditsLabel(n);
  if (n >= 100) return `$${n.toFixed(0)}`;
  return `$${n.toFixed(2)}`;
}

export function activityTimestamp(session: {
  startedAt: string | null;
  lastEventAt: string | null;
}): string | null {
  return session.lastEventAt ?? session.startedAt;
}

export function formatRelativeTime(
  iso: string | null,
  nowMs = Date.now(),
): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const deltaSec = Math.round((nowMs - t) / 1000);
  const abs = Math.abs(deltaSec);
  const rtf = relativeTimeFormat();
  if (abs < 60) return rtf.format(-deltaSec, "second");
  if (abs < 3600) return rtf.format(-Math.round(deltaSec / 60), "minute");
  if (abs < 86_400) return rtf.format(-Math.round(deltaSec / 3600), "hour");
  if (abs < 30 * 86_400) return rtf.format(-Math.round(deltaSec / 86_400), "day");
  return formatAbsoluteTime(iso);
}

export function formatAbsoluteTime(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString("zh-CN", { hour12: false });
}

export function disclaimer(rateCardAsOf: string, apiPricesAsOf?: string): string {
  const qwen = apiPricesAsOf
    ? ` 千问按官方人民币价换算为 USD，费率日期 ${apiPricesAsOf}。`
    : "";
  return `本地日志估算，不代表 OpenAI 账单（Codex 费率 ${rateCardAsOf}）。${qwen}`;
}

export function sourceLabel(source: SessionSource = "codex"): string {
  return {
    codex: "Codex",
    claude: "Claude Code",
    cursor: "Cursor",
    pi: "pi",
    dsh: "DeepSeek Harness",
    opencode: "OpenCode",
    antigravity: "Antigravity",
    vibe: "Mistral Vibe",
  }[source];
}

export function formatCostTokens(cost: Cost): string {
  if (cost.unmeasured && cost.raw === 0) return "—";
  return `${cost.unmeasured ? "≥ " : ""}${formatCompactTokens(cost.raw)}`;
}

export function usageNote(cost: Cost): string {
  return cost.unmeasured ? `${cost.unmeasured.toLocaleString("en-US")} 次调用的 token 用量未记录；统计只包含已记录用量。` : "";
}
