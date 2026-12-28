import type { Cost } from "./api";
import { costValue, type CostUnit } from "./format";

export type SessionSortMode = "recent" | "cost" | "waste";

type Sortable = { cost: Cost; waste: Cost };

/**
 * Order by the selected unit. A session with no value in that unit goes last:
 * its token count is on another scale and would outrank every priced session.
 */
export function sortSessions<T extends Sortable>(
  sessions: readonly T[],
  mode: SessionSortMode,
  unit: CostUnit,
): T[] {
  if (mode === "recent") return [...sessions];
  const key = mode === "cost" ? "cost" : "waste";
  return [...sessions].sort((a, b) => {
    const av = costValue(a[key], unit);
    const bv = costValue(b[key], unit);
    if (av == null || bv == null) {
      if (av != null) return -1;
      if (bv != null) return 1;
      return b[key].raw - a[key].raw;
    }
    return bv - av;
  });
}
