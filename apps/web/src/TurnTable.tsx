import { memo, Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { SessionSource, Turn } from "./api";
import { LABEL_CHIP, treeAppearance } from "./buckets";
import { downloadCsv } from "./csv";
import {
  costValue,
  formatCost,
  formatCostTitle,
  formatExactTokens,
  formatPercent,
  formatPerformanceNumber,
  type CostUnit,
} from "./format";
import { copyText } from "./clipboard";
import { useUnit } from "./UnitContext";
import { MixBar } from "./MixBar";
import { TurnSparkline } from "./TurnSparkline";
import { BareButton, Button, Icon, Panel } from "./ui";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import {
  TURN_PAGE_SIZE,
  highlightScrollBehavior,
  nextTurnLimit,
  sortTurnsDescending,
  turnTimestamp,
  visibleTurnWindow,
} from "./turn-page";

type Props = {
  turns: Turn[];
  turnIds: Set<string>;
  highlightTurnId: string | null;
  highlightNonce?: number;
  resetKey: string;
  scopeLabel?: string;
  /** Sharpens the missing-TTFT note where one source can record more. */
  source?: SessionSource;
};

type SortKey = "time" | "input" | "output" | "cost" | "ttft" | "speed";
type QuickFilter = "all" | "flagged" | "tools";
type DetailTab = "prompt" | "response" | "tools";

function excerpt(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + "…";
}

function formatToolNames(turn: Turn): string {
  if (turn.tools.length === 0) return "—";
  return turn.tools.map((t) => t.name).join(", ");
}

function formatTools(turn: Turn): string {
  if (turn.tools.length === 0) return "—";
  return turn.tools.map((t) => `${t.name}(${t.input})`).join(", ");
}

function formatTokenRate(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

function formatTurnDateTime(iso: string): string {
  return Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleString("zh-CN", { hour12: false })
    : "—";
}

function formatTurnTime(iso: string): string {
  return Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleTimeString("zh-CN", { hour12: false })
    : "—";
}

function turnCostUnit(turn: Turn, unit: CostUnit): "credits" | "usd" {
  if (unit === "credits" || unit === "usd") return unit;
  return turn.cost.usd != null && turn.cost.credits == null ? "usd" : "credits";
}

function turnNumericCost(turn: Turn, unit: CostUnit): number {
  const moneyUnit = turnCostUnit(turn, unit);
  return costValue(turn.cost, moneyUnit) ?? -1;
}

function isFlaggedTurn(turn: Turn): boolean {
  return turn.bucket === "reread" || (turn.labels?.length ?? 0) > 0;
}

function CopySnippetButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
  }, []);
  return (
    <button
      type="button"
      className={`turn-copy-btn${copied === "done" ? " is-copied" : ""}`}
      aria-label={`${copied === "done" ? "已复制" : copied === "failed" ? "复制失败：" : "复制"}${label}`}
      onClick={() => {
        void copyText(text).then((ok) => {
          setCopied(ok ? "done" : "failed");
          if (timerRef.current != null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => setCopied(null), 1500);
        });
      }}
    >
      <Icon name={copied === "done" ? "check" : "copy"} />
      <span>{copied === "done" ? "已复制" : copied === "failed" ? "复制失败" : "复制"}</span>
    </button>
  );
}

function TurnDetailContent({
  turn,
  displayDateTime,
  ttft,
  speed,
  ttftNote,
  speedNote,
}: {
  turn: Turn;
  displayDateTime: string;
  ttft: string;
  speed: string;
  ttftNote: string;
  speedNote: string;
}) {
  const [tab, setTab] = useState<DetailTab>("prompt");
  const hasResponse = Boolean(turn.response);
  const toolCount = turn.tools.length;
  // 有费用却没有费率：金额是日志自带的，不是按价格表估算的。
  const loggedCost = !turn.pricing && turn.cost.usd != null && turn.cost.credits == null;
  const panelId = `turn-panel-${turn.id}`;
  const tabProps = (id: DetailTab) => ({
    type: "button" as const,
    role: "tab",
    id: `${panelId}-${id}`,
    "aria-controls": panelId,
    "aria-selected": tab === id,
    tabIndex: tab === id ? 0 : -1,
    className: tab === id ? "is-active" : "",
    onClick: () => setTab(id),
  });

  return (
    <div className="turn-detail-inner">
      <div className="turn-detail-summary mono" role="group" aria-label="Token 与费用明细">
        <span>{displayDateTime}</span>
        <span>{turn.model ?? "未记录模型"}{turn.effort ? ` · ${turn.effort}` : ""}</span>
        <span>
          {turn.fastMode ? "Fast" : "Standard"}
          {turn.pricing
            ? ` ×${turn.pricing.multiplier}`
            : turn.cost.credits == null && turn.cost.usd == null
              ? " · 未定价"
              : loggedCost ? " · 日志费用" : ""}
        </span>
        <span>
          总量 <b>{turn.usageRecorded === false ? "用量未记录" : formatExactTokens(turn.cost.raw)}</b>
        </span>
        <span>
          未缓存 <b>{turn.usageRecorded === false ? "—" : formatExactTokens(turn.cost.uncached_input)}</b>
        </span>
        <span>
          缓存 <b>{turn.usageRecorded === false ? "—" : formatExactTokens(turn.cost.cached_input)}</b>
        </span>
        <span>
          输出 <b>{turn.usageRecorded === false ? "—" : formatExactTokens(turn.cost.output)}</b>
        </span>
        {turn.usage.cache_write_input_tokens > 0 && (
          <span>
            缓存写入 <b>{formatExactTokens(turn.usage.cache_write_input_tokens)}</b>
          </span>
        )}
        <span title={formatCostTitle(turn.cost, "credits")}>
          Credits <b>{formatCost(turn.cost, "credits")}</b>
        </span>
        <span title={formatCostTitle(turn.cost, "usd")}>
          USD <b>{formatCost(turn.cost, "usd")}</b>
        </span>
        <span className="turn-detail-perf" role="group" aria-label="本次 LLM 请求性能">
          <span>TTFT <b>{ttft} s</b></span>
          <span>速率 <b>{speed} tok/s</b></span>
        </span>
      </div>

      <p className="turn-evidence-meta">
        {turn.requestPerformance?.ttftMs == null ? ttftNote : "TTFT 为本次请求发出到首 token 的等待时间"}。{speedNote}。
      </p>

      {turn.pricing && (
        <p className="turn-evidence-meta mono" aria-label="Token 单价">
          单价（每百万 token · {turn.pricing.unit === "usd" ? "USD" : "credits"}）：输入{" "}
          {formatTokenRate(turn.pricing.input)} · 缓存{" "}
          {formatTokenRate(turn.pricing.cached)} · 输出{" "}
          {formatTokenRate(turn.pricing.output)}
          {turn.pricing.cacheWrite != null
            ? ` · 缓存写入 ${formatTokenRate(turn.pricing.cacheWrite)}`
            : ""}
        </p>
      )}

      <div
        className="turn-detail-tabs"
        role="tablist"
        aria-label="本轮内容"
        onKeyDown={(event) => {
          if (
            event.key !== "ArrowLeft" &&
            event.key !== "ArrowRight" &&
            event.key !== "Home" &&
            event.key !== "End"
          ) {
            return;
          }
          const tabs: DetailTab[] = hasResponse
            ? ["prompt", "response", "tools"]
            : ["prompt", "tools"];
          const currentIdx = tabs.indexOf(tab);
          if (currentIdx < 0) return;
          event.preventDefault();
          const nextIdx =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? tabs.length - 1
                : event.key === "ArrowRight"
                  ? (currentIdx + 1) % tabs.length
                  : (currentIdx - 1 + tabs.length) % tabs.length;
          const nextTab = tabs[nextIdx];
          if (!nextTab) return;
          setTab(nextTab);
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
          buttons[nextIdx]?.focus();
        }}
      >
        <button {...tabProps("prompt")}>
          Prompt
        </button>
        {hasResponse && (
          <button {...tabProps("response")}>
            回复
          </button>
        )}
        <button {...tabProps("tools")}>
          工具调用 ({toolCount})
        </button>
      </div>

      <div className="turn-detail-panel" role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`}>
        {tab === "prompt" && (
          <div className="turn-code-block">
            <div className="turn-code-head">
              <span>用户提示</span>
              {turn.prompt && <CopySnippetButton text={turn.prompt} label="提示词" />}
            </div>
            <pre>{turn.prompt || "（无用户提示）"}</pre>
          </div>
        )}
        {tab === "response" && hasResponse && (
          <div className="turn-code-block">
            <div className="turn-code-head">
              <span>模型回复</span>
              <CopySnippetButton text={turn.response!} label="模型回复" />
            </div>
            <pre>{turn.response}</pre>
          </div>
        )}
        {tab === "tools" && (
          toolCount === 0 ? (
            <p className="empty-turns">该轮没有工具调用。</p>
          ) : (
            <ul className="turn-tool-list">
              {turn.tools.map((tool, i) => (
                <li key={`${turn.id}-tool-${i}`} className="turn-tool-item">
                  <div className="turn-code-head">
                    <strong className="mono">{tool.name}</strong>
                    {tool.input && <CopySnippetButton text={tool.input} label="工具参数" />}
                  </div>
                  <pre>{tool.input || "（无输入）"}</pre>
                  {tool.outputPreview && (
                    <p className="turn-output">
                      {tool.outputPreview}
                      {tool.outputBytes > 0 && (
                        <span className="mono">
                          {" "}· {tool.outputBytes.toLocaleString("en-US")} B ·{" "}
                          {tool.outputSha256.slice(0, 8)}
                        </span>
                      )}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )
        )}
      </div>
    </div>
  );
}

export const TurnTable = memo(TurnTableView);

function TurnTableView({
  turns,
  turnIds,
  highlightTurnId,
  highlightNonce = 0,
  resetKey,
  scopeLabel,
  source,
}: Props) {
  const { unit } = useUnit();
  const baseTurns = useMemo(
    () => sortTurnsDescending(turns.filter((t) => turnIds.has(t.id))),
    [turns, turnIds],
  );
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [turnQuery, setTurnQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("time");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [limit, setLimit] = useState(TURN_PAGE_SIZE);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [newTurnIds, setNewTurnIds] = useState<Set<string>>(() => new Set());
  const seenTurnIdsRef = useRef<Set<string>>(new Set());
  const initializedResetKeyRef = useRef<string | null>(null);
  const highlightTimersRef = useRef<Map<string, number>>(new Map());
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());

  const flaggedCount = useMemo(
    () => baseTurns.filter(isFlaggedTurn).length,
    [baseTurns],
  );
  const toolsCount = useMemo(
    () => baseTurns.filter((t) => t.tools.length > 0).length,
    [baseTurns],
  );

  const filtered = useMemo(() => {
    const byFilter =
      quickFilter === "flagged"
        ? baseTurns.filter(isFlaggedTurn)
        : quickFilter === "tools"
          ? baseTurns.filter((t) => t.tools.length > 0)
          : baseTurns;
    const q = turnQuery.trim().toLowerCase();
    const subset = q
      ? byFilter.filter((t) => {
          if (t.prompt.toLowerCase().includes(q)) return true;
          if (t.response?.toLowerCase().includes(q)) return true;
          if (t.model?.toLowerCase().includes(q)) return true;
          return t.tools.some((tool) => tool.name.toLowerCase().includes(q));
        })
      : byFilter;
    if (sortKey === "time" && sortDir === "desc") return subset;
    const dir = sortDir === "asc" ? 1 : -1;
    return [...subset].sort((a, b) => {
      if (sortKey === "time") {
        const at = Date.parse(turnTimestamp(a)) || 0;
        const bt = Date.parse(turnTimestamp(b)) || 0;
        return (at - bt) * dir;
      }
      if (sortKey === "input") {
        const av = a.cost.uncached_input + a.cost.cached_input;
        const bv = b.cost.uncached_input + b.cost.cached_input;
        return (av - bv) * dir;
      }
      if (sortKey === "output") {
        return (a.cost.output - b.cost.output) * dir;
      }
      if (sortKey === "cost") {
        return (turnNumericCost(a, unit) - turnNumericCost(b, unit)) * dir;
      }
      if (sortKey === "ttft") {
        const av = a.requestPerformance?.ttftMs ?? -1;
        const bv = b.requestPerformance?.ttftMs ?? -1;
        return (av - bv) * dir;
      }
      const av = a.requestPerformance?.outputTokensPerSecond ?? -1;
      const bv = b.requestPerformance?.outputTokensPerSecond ?? -1;
      return (av - bv) * dir;
    });
  }, [baseTurns, quickFilter, turnQuery, sortKey, sortDir, unit]);

  function exportTurnsCsv() {
    const header = [
      "timestamp",
      "model",
      "bucket",
      "tools",
      "input_tokens",
      "cached_tokens",
      "output_tokens",
      "credits",
      "usd",
      "ttft_ms",
      "tok_per_s",
      "prompt",
    ];
    const rows = filtered.map((t) => [
      turnTimestamp(t),
      t.model ?? "",
      t.bucket ?? "",
      t.tools.map((x) => x.name).join("; "),
      t.cost.uncached_input + t.cost.cached_input,
      t.cost.cached_input,
      t.cost.output,
      t.cost.credits ?? "",
      t.cost.usd ?? "",
      t.requestPerformance?.ttftMs ?? "",
      t.requestPerformance?.outputTokensPerSecond ?? "",
      t.prompt.replace(/\s+/g, " ").slice(0, 240),
    ]);
    downloadCsv(
      `turns-${(scopeLabel || "session").replace(/[^\w\u4e00-\u9fa5-]+/g, "_")}.csv`,
      header,
      rows,
    );
  }

  function toggleSort(nextKey: SortKey) {
    if (sortKey === nextKey) {
      setSortDir((current) => (current === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(nextKey);
      setSortDir("desc");
    }
  }

  function sortIndicator(key: SortKey): string {
    if (sortKey !== key) return "";
    return sortDir === "desc" ? " ↓" : " ↑";
  }

  useEffect(() => {
    setLimit(TURN_PAGE_SIZE);
    setExpandedId(null);
    setQuickFilter("all");
    setTurnQuery("");
    seenTurnIdsRef.current.clear();
    initializedResetKeyRef.current = null;
    for (const timer of highlightTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    highlightTimersRef.current.clear();
    setNewTurnIds(new Set());
  }, [resetKey]);

  useEffect(() => {
    return () => {
      for (const timer of highlightTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      highlightTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (initializedResetKeyRef.current !== resetKey) {
      for (const t of turns) seenTurnIdsRef.current.add(t.id);
      initializedResetKeyRef.current = resetKey;
      return;
    }
    const incoming: string[] = [];
    for (const t of turns) {
      if (!seenTurnIdsRef.current.has(t.id)) {
        seenTurnIdsRef.current.add(t.id);
        incoming.push(t.id);
      }
    }
    if (incoming.length === 0) return;
    setNewTurnIds((prev) => {
      const next = new Set(prev);
      for (const id of incoming) next.add(id);
      return next;
    });
    for (const id of incoming) {
      const existing = highlightTimersRef.current.get(id);
      if (existing != null) window.clearTimeout(existing);
      const timer = window.setTimeout(() => {
        highlightTimersRef.current.delete(id);
        setNewTurnIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }, 2400);
      highlightTimersRef.current.set(id, timer);
    }
  }, [turns, resetKey]);

  const visible = visibleTurnWindow(filtered, limit, highlightTurnId);
  const hasExpandedVisible = expandedId != null && visible.some((t) => t.id === expandedId);

  useEffect(() => {
    if (!highlightTurnId) return;
    setQuickFilter("all");
    setTurnQuery("");
    setExpandedId(highlightTurnId);
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    rowRefs.current.get(highlightTurnId)?.scrollIntoView({
      block: "nearest",
      behavior: highlightScrollBehavior(reduceMotion),
    });
  }, [highlightTurnId, highlightNonce]);

  const costColLabel =
    unit === "credits" ? "费用 (credits)" : unit === "usd" ? "费用 (USD)" : "费用";

  return (
    <Panel className="turn-table-wrap chart-card">
      <div className="turn-table-head">
        <div className="turn-table-title-group">
          <h3>
            轮次明细 · {scopeLabel || "本会话"} ({visible.length}
            {filtered.length !== visible.length ? ` / ${filtered.length}` : ""})
          </h3>
          <TurnSparkline turns={filtered} />
        </div>
        <div className="turn-table-controls">
          {baseTurns.length > 0 && (
            <div className="turn-search-wrap">
              <Icon name="search" />
              <input
                type="search"
                className="turn-search-input"
                value={turnQuery}
                placeholder="筛选提示词或工具…"
                aria-label="筛选本会话轮次"
                onChange={(e) => setTurnQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    if (turnQuery) setTurnQuery("");
                    else e.currentTarget.blur();
                  }
                }}
              />
              {turnQuery && (
                <button
                  type="button"
                  className="turn-search-clear"
                  aria-label="清除轮次筛选"
                  onClick={() => setTurnQuery("")}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          )}
          <div className="turn-filter-group" role="group" aria-label="轮次快捷筛选">
            <button
              type="button"
              className={quickFilter === "all" ? "is-active" : ""}
              aria-pressed={quickFilter === "all"}
              onClick={() => setQuickFilter("all")}
            >
              全部 ({baseTurns.length})
            </button>
            <button
              type="button"
              className={quickFilter === "flagged" ? "is-active" : ""}
              aria-pressed={quickFilter === "flagged"}
              disabled={flaggedCount === 0}
              onClick={() => setQuickFilter("flagged")}
            >
              可优化 ({flaggedCount})
            </button>
            <button
              type="button"
              className={quickFilter === "tools" ? "is-active" : ""}
              aria-pressed={quickFilter === "tools"}
              disabled={toolsCount === 0}
              onClick={() => setQuickFilter("tools")}
            >
              含工具 ({toolsCount})
            </button>
          </div>
          {hasExpandedVisible && (
            <button
              type="button"
              className="turn-export-btn"
              title="收起当前展开的轮次详情 (Esc)"
              onClick={() => setExpandedId(null)}
            >
              收起详情
            </button>
          )}
          {filtered.length > 0 && (
            <button
              type="button"
              className="turn-export-btn"
              title="导出当前筛选后的轮次为 CSV"
              onClick={exportTurnsCsv}
            >
              导出 CSV
            </button>
          )}
          {filtered.length > 0 && (
            <div className="mix-legend">
              <span className="swatch uncached" /> 未缓存
              <span className="swatch cached" /> 缓存
              <span className="swatch output" /> 输出
            </div>
          )}
        </div>
      </div>
      {filtered.length === 0 ? (
        <p className="empty-turns">
          {quickFilter !== "all" || turnQuery.trim() !== "" ? (
            <>
              当前筛选条件下没有匹配的轮次。
              <button
                type="button"
                className="session-clear-link"
                onClick={() => {
                  setQuickFilter("all");
                  setTurnQuery("");
                }}
              >
                重置筛选
              </button>
            </>
          ) : (
            "该节点没有轮次。点选「本会话」查看全部。"
          )}
        </p>
      ) : (
        <>
          <div
            className="turn-table-scroll"
            role="region"
            aria-label="轮次明细表，可横向滚动"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === "Escape" && expandedId != null) {
                event.preventDefault();
                setExpandedId(null);
              }
            }}
          >
            <table className="turn-table">
              <caption className="visually-hidden">
                轮次用量，点击行或时间旁的按钮展开明细
              </caption>
              <TableHeader>
                <TableRow>
                  <TableHead
                    scope="col"
                    className="col-time"
                    aria-sort={sortKey === "time" ? (sortDir === "desc" ? "descending" : "ascending") : "none"}
                  >
                    <button type="button" className="turn-sort-btn" onClick={() => toggleSort("time")}>
                      时间{sortIndicator("time")}
                    </button>
                  </TableHead>
                  <TableHead scope="col" className="col-prompt">本轮目的</TableHead>
                  <TableHead scope="col" className="col-bucket">分类</TableHead>
                  <TableHead scope="col" className="col-tools">工具</TableHead>
                  <TableHead scope="col" className="col-mix">构成</TableHead>
                  <TableHead scope="col" className="col-cache turn-cache" title="已缓存输入 ÷ 输入">缓存</TableHead>
                  <TableHead
                    scope="col"
                    className="col-tok turn-token num-col"
                    title="输入 token，包含已缓存部分"
                    aria-sort={sortKey === "input" ? (sortDir === "desc" ? "descending" : "ascending") : "none"}
                  >
                    <button type="button" className="turn-sort-btn is-right" onClick={() => toggleSort("input")}>
                      Token 输入{sortIndicator("input")}
                    </button>
                  </TableHead>
                  <TableHead
                    scope="col"
                    className="col-tok turn-token num-col"
                    title="输出 token"
                    aria-sort={sortKey === "output" ? (sortDir === "desc" ? "descending" : "ascending") : "none"}
                  >
                    <button type="button" className="turn-sort-btn is-right" onClick={() => toggleSort("output")}>
                      Token 输出{sortIndicator("output")}
                    </button>
                  </TableHead>
                  <TableHead
                    scope="col"
                    className="col-cost turn-cost num-col"
                    title="本轮估算费用"
                    aria-sort={sortKey === "cost" ? (sortDir === "desc" ? "descending" : "ascending") : "none"}
                  >
                    <button type="button" className="turn-sort-btn is-right" onClick={() => toggleSort("cost")}>
                      {costColLabel}{sortIndicator("cost")}
                    </button>
                  </TableHead>
                  <TableHead
                    scope="col"
                    className="col-perf turn-performance num-col"
                    title="本次请求发出到首 token 的等待时间"
                    aria-sort={sortKey === "ttft" ? (sortDir === "desc" ? "descending" : "ascending") : "none"}
                  >
                    <button type="button" className="turn-sort-btn is-right" onClick={() => toggleSort("ttft")}>
                      TTFT (s){sortIndicator("ttft")}
                    </button>
                  </TableHead>
                  <TableHead
                    scope="col"
                    className="col-perf turn-performance num-col"
                    title="本次请求的输出 token 速度；有 TTFT 时按解码时长（请求时长 − TTFT）计算"
                    aria-sort={sortKey === "speed" ? (sortDir === "desc" ? "descending" : "ascending") : "none"}
                  >
                    <button type="button" className="turn-sort-btn is-right" onClick={() => toggleSort("speed")}>
                      tok/s{sortIndicator("speed")}
                    </button>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((t) => {
                  const appearance = t.bucket
                    ? treeAppearance(t.bucket, "bucket", t.bucket)
                    : null;
                  const expanded = expandedId === t.id;
                  const displayTime = turnTimestamp(t);
                  const displayDateTime = formatTurnDateTime(displayTime);
                  const performance = t.requestPerformance;
                  const inputTokens =
                    t.cost.uncached_input + t.cost.cached_input;
                  const moneyUnit = turnCostUnit(t, unit);
                  const ttft = formatPerformanceNumber(
                    performance?.ttftMs == null ? null : performance.ttftMs / 1000,
                  );
                  const speed = formatPerformanceNumber(
                    performance?.outputTokensPerSecond,
                  );
                  const speedNote = performance?.speedSource === "decode"
                    ? "本次请求输出 token ÷ 解码时长（请求时长 − 首 token 等待）"
                    : performance?.speedSource === "duration"
                      ? "本次请求输出 token ÷ 请求总耗时（含首 token 等待）"
                      : performance?.speedSource === "recorded"
                        ? "采用日志记录的本次请求输出速度"
                        : "日志未记录本次请求的输出速度或完整耗时";
                  const ttftNote = performance?.ttftMs == null
                    ? source === "pi"
                      ? "该 pi 会话未记录首 token 时间 · 启用 request-timing 扩展后新请求会记录"
                      : "日志未记录本次请求的首 token 等待时间"
                    : `${performance.ttftMs.toLocaleString("en-US")} ms`;
                  return (
                    <Fragment key={t.id}>
                      <TableRow
                        ref={(el) => {
                          if (el) rowRefs.current.set(t.id, el);
                          else rowRefs.current.delete(t.id);
                        }}
                        className={[
                          "turn-clickable-row",
                          highlightTurnId === t.id ? "highlighted" : "",
                          expanded ? "expanded" : "",
                          newTurnIds.has(t.id) ? "turn-row-new" : "",
                          isFlaggedTurn(t) ? "is-flagged" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={(event) => {
                          if (
                            event.target instanceof Element &&
                            event.target.closest("button, a, input")
                          ) {
                            return;
                          }
                          if (window.getSelection()?.toString()) return;
                          setExpandedId((current) => (current === t.id ? null : t.id));
                        }}
                      >
                        <TableCell title={displayDateTime}>
                          <BareButton
                            type="button"
                            className="turn-expand"
                            aria-expanded={expanded}
                            aria-controls={
                              expanded ? `turn-detail-${t.id}` : undefined
                            }
                            aria-label={`${expanded ? "收起" : "展开"} ${displayDateTime} 的轮次明细`}
                            onClick={() =>
                              setExpandedId((current) =>
                                current === t.id ? null : t.id,
                              )
                            }
                          >
                            <Icon name="chevron" />
                            <time dateTime={displayTime || undefined}>
                              {formatTurnTime(displayTime)}
                            </time>
                          </BareButton>
                        </TableCell>
                        <TableCell className="prompt-col" title={t.prompt}>
                          {excerpt(t.prompt, 100)}
                        </TableCell>
                        <TableCell className="bucket-col">
                          {appearance ? (
                            <span className={`bucket-chip bucket-pill is-${t.bucket ?? "other"}`}>
                              {appearance.label}
                            </span>
                          ) : (
                            "—"
                          )}
                          {(t.labels ?? []).map((label) => (
                            <span key={label} className="label-chip">
                              {LABEL_CHIP[label] ?? label}
                            </span>
                          ))}
                          {t.fastMode && (
                            <span
                              className="badge fast turn-fast"
                              title={
                                t.pricing
                                  ? `该轮使用 Fast；${t.pricing.unit === "usd" ? "USD" : "购入 credits"} 费用 ×${t.pricing.multiplier}`
                                  : t.cost.credits == null
                                    ? "该轮使用 Fast；模型尚未定价"
                                    : "该轮使用 Fast；费用倍率按模型费率计算"
                              }
                            >
                              Fast{t.pricing ? ` ×${t.pricing.multiplier}` : ""}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="tools-col" title={formatTools(t)}>
                          {formatToolNames(t)}
                        </TableCell>
                        <TableCell className="mix-col">
                          <MixBar
                            className="turn-mix"
                            label="未缓存 / 缓存 / 输出"
                            segments={[
                              {
                                key: "uncached",
                                label: "未缓存",
                                value: t.cost.uncached_input,
                                className: "uncached",
                              },
                              {
                                key: "cached",
                                label: "缓存",
                                value: t.cost.cached_input,
                                className: "cached",
                              },
                              {
                                key: "output",
                                label: "输出",
                                value: t.cost.output,
                                className: "output",
                              },
                            ]}
                          />
                        </TableCell>
                        <TableCell
                          className="turn-cache num-col"
                          title={
                            inputTokens > 0
                              ? `已缓存 ${formatExactTokens(t.cost.cached_input)} / 输入 ${formatExactTokens(inputTokens)}`
                              : "该轮没有输入用量记录"
                          }
                        >
                          {inputTokens > 0
                            ? formatPercent((100 * t.cost.cached_input) / inputTokens, 0)
                            : "—"}
                        </TableCell>
                        <TableCell
                          className="turn-token num-col"
                          title={`输入 ${formatExactTokens(inputTokens)} tokens · 未缓存 ${formatExactTokens(t.cost.uncached_input)} + 已缓存 ${formatExactTokens(t.cost.cached_input)}`}
                        >
                          {t.usageRecorded === false
                            ? "用量未记录"
                            : formatExactTokens(inputTokens)}
                        </TableCell>
                        <TableCell
                          className="turn-token num-col"
                          title={`输出 ${formatExactTokens(t.cost.output)} tokens`}
                        >
                          {t.usageRecorded === false
                            ? "用量未记录"
                            : formatExactTokens(t.cost.output)}
                        </TableCell>
                        <TableCell
                          className="turn-cost num-col"
                          title={formatCostTitle(t.cost, moneyUnit)}
                        >
                          {formatCost(t.cost, moneyUnit)}
                        </TableCell>
                        <TableCell className="turn-performance num-col" title={ttftNote}>
                          {ttft}
                        </TableCell>
                        <TableCell className="turn-performance num-col" title={speedNote}>
                          {speed}
                        </TableCell>
                      </TableRow>
                      {expanded && (
                        <TableRow className="turn-detail" id={`turn-detail-${t.id}`}>
                          <TableCell colSpan={11}>
                            <TurnDetailContent
                              turn={t}
                              displayDateTime={displayDateTime}
                              ttft={ttft}
                              speed={speed}
                              ttftNote={ttftNote}
                              speedNote={speedNote}
                            />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </table>
          </div>
          {visible.length < filtered.length && (
            <Button
              className="load-more"
              onClick={() => setLimit(nextTurnLimit(limit, filtered.length))}
            >
              加载更多（还有 {filtered.length - visible.length} 轮）
            </Button>
          )}
        </>
      )}
    </Panel>
  );
}
