import { useEffect, useState, type CSSProperties } from "react";
import type { Overview } from "./api";
import { ChartTooltip, useChartTooltip } from "./ChartTooltip";
import {
  barHeightPct,
  chartMax,
  dayHasMixedUnpriced,
  dayMetricValue,
  formatDayReading,
  dayUnpricedRaw,
  flaggedValue,
  formatChartDay,
  isWeekendDate,
  localDateString,
  niceChartTicks,
  shouldLabelChartDay,
  trendColumnAriaLabel,
  trendContentMinWidth,
  type ChartMetric,
} from "./chart-metric";
import { formatChartNumber } from "./format";
import { ModelFilterSelect } from "./ModelFilterSelect";
import { useModelFilteredOverview } from "./useModelFilteredOverview";
import { useFlashOnChange } from "./motion";
import { BareButton, Icon, Panel, SegmentedControl, StatePanel, srTable } from "./ui";
import { Button } from "./components/ui/button";
import {
  heatCalendar,
  metricSeries,
  overlaySegments,
  trendOverlay,
  type TrendMode,
} from "./visual-metrics";

type Props = {
  overview: Overview;
  chartMetric: ChartMetric;
  onChartMetric: (metric: ChartMetric) => void;
  filterScope: string;
  fetchOverviewForModel: (model: string) => Promise<Overview>;
  onFocusSlice: (key: string | null) => void;
  onDrillDay?: (date: string) => void;
};

const METRICS: { id: ChartMetric; label: string }[] = [
  { id: "tokens", label: "tokens" },
  { id: "credits", label: "credits" },
  { id: "usd", label: "USD" },
];

const MODES: Array<{ id: TrendMode; label: string }> = [
  { id: "daily", label: "每日" },
  { id: "cumulative", label: "累计" },
  { id: "moving", label: "7 日均" },
];

const TREND_MODE_KEY = "token-analyser:trend-mode";
const TREND_VIEW_KEY = "token-analyser:trend-view";

function readTrendModePref(): TrendMode {
  try {
    const raw = window.localStorage.getItem(TREND_MODE_KEY);
    if (raw === "daily" || raw === "cumulative" || raw === "moving") return raw;
  } catch {
    // Ignore storage errors.
  }
  return "daily";
}

function readTrendViewPref(): "bars" | "calendar" {
  try {
    const raw = window.localStorage.getItem(TREND_VIEW_KEY);
    if (raw === "bars" || raw === "calendar") return raw;
  } catch {
    // Ignore storage errors.
  }
  return "bars";
}

/**
 * The daily ledger. Bar height is the selected metric; the darker segment is the
 * usage associated with ledger/parse anomalies. A striped base marks tokens that
 * have no price, which is a data-quality signal, not a zero-cost day.
 */
export function TrendPanel({
  overview: baseOverview,
  chartMetric,
  onChartMetric,
  filterScope,
  fetchOverviewForModel,
  onFocusSlice,
  onDrillDay,
}: Props) {
  const {
    model,
    setModel,
    overview,
    loading,
    error,
    retry,
  } = useModelFilteredOverview(baseOverview, filterScope, fetchOverviewForModel);
  const [mode, setMode] = useState<TrendMode>(readTrendModePref);
  const [chartView, setChartView] = useState<"bars" | "calendar">(readTrendViewPref);

  function handleModeChange(next: TrendMode) {
    setMode(next);
    try {
      window.localStorage.setItem(TREND_MODE_KEY, next);
    } catch {
      // Ignore storage errors.
    }
  }

  function handleChartViewChange(next: "bars" | "calendar") {
    setChartView(next);
    try {
      window.localStorage.setItem(TREND_VIEW_KEY, next);
    } catch {
      // Ignore storage errors.
    }
  }
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 780px)").matches,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 780px)");
    const update = () => setIsNarrow(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const barTip = useChartTooltip();
  const heatTip = useChartTooltip();
  const hovered = barTip.active;
  const hoveredHeat = heatTip.active;
  const metric = chartMetric;
  const days = overview?.days ?? [];
  const dayByDate = new Map(days.map((day) => [day.date, day]));
  const max = chartMax(days.map((day) => dayMetricValue(day, metric)));
  const ticks = niceChartTicks(max);
  const knownValues = days
    .map((day) => dayMetricValue(day, metric))
    .filter((value): value is number => value != null);
  const hasData = knownValues.some((value) => value > 0);
  const average =
    knownValues.length >= 2 && knownValues.length === days.length &&
      days.every((day) => !day.cost.unmeasured && (metric === "tokens" || day.unpricedRaw === 0))
      ? knownValues.reduce((sum, value) => sum + value, 0) / knownValues.length
      : null;
  const today = localDateString(new Date());
  const todayValue =
    days.find((day) => day.date === today) != null
      ? dayMetricValue(
          days.find((day) => day.date === today)!,
          metric,
        )
      : null;
  const todayFlash = useFlashOnChange(todayValue);
  const selectedMetric = metric;
  const points = metricSeries(days, metric);
  const overlay = mode === "daily" ? null : trendOverlay(points, mode);
  // Moving averages share the bar scale; cumulative totals need their own
  // explicitly labelled axis instead of a hidden second scale.
  const overlayMax = mode === "cumulative" ? chartMax(overlay ?? []) : max;
  const calendar = heatCalendar(days, metric);
  const label = (value: number | null) =>
    value == null ? "—" : formatChartNumber(value, metric);
  const readingForDate = (date: string) => {
    const day = dayByDate.get(date);
    return day ? formatDayReading(day, metric) : "—";
  };
  return (
    <Panel role="region" className="chart-card trend-panel" data-testid="trend-chart" aria-label="每日支出趋势">
      <div className="chart-head">
        <div>
          <h3 className="chart-title">每日用量趋势</h3>
        </div>
        <div className="chart-head-controls">
          <ModelFilterSelect
            id="trend-model-filter"
            models={baseOverview.models}
            value={model}
            onChange={setModel}
            disabled={loading}
          />
          <SegmentedControl
            className="chart-metric-tabs"
            label="趋势图单位"
            value={selectedMetric}
            options={METRICS}
            onChange={onChartMetric}
          />
          {chartView === "bars" && (
            <div className="trend-modes" role="group" aria-label="趋势叠加方式">
              {MODES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="trend-mode"
                  aria-pressed={mode === item.id}
                  onClick={() => handleModeChange(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          {calendar.length > 0 && (
            <div className="trend-modes" role="group" aria-label="趋势视图切换">
              <button
                type="button"
                className="trend-mode"
                aria-pressed={chartView === "bars"}
                onClick={() => handleChartViewChange("bars")}
              >
                柱状图
              </button>
              <button
                type="button"
                className="trend-mode"
                aria-pressed={chartView === "calendar"}
                onClick={() => handleChartViewChange("calendar")}
              >
                日历
              </button>
            </div>
          )}
        </div>
      </div>
      {overview == null ? (
        <StatePanel
          compact
          kind={error ? "error" : "loading"}
          title={error ? "按模型筛选失败" : "正在加载所选模型数据"}
          description={error ?? "数据就绪后自动显示，不会展示其他模型的数字。"}
        >
          {error ? (
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              重试
            </Button>
          ) : null}
        </StatePanel>
      ) : overview.days.length === 0 ? (
        <p className="empty-inline">该时间范围内没有每日用量。</p>
      ) : (
        <>
          {chartView === "bars" && (
          <>
          <div className="chart-body trend" onScroll={barTip.reposition}>
            <div className="trend-content" style={{ minWidth: trendContentMinWidth(overview.days.length) }}>
              {overlay && (
                <svg
                  className="trend-overlay"
                  viewBox={`0 0 ${Math.max(1, overlay.length)} 100`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {overlaySegments(overlay, overlayMax).map((points, index) => (
                    <polyline key={index} pathLength={1} points={points} />
                  ))}
                </svg>
              )}
              {hasData ? (
              <div className="grid">
                {ticks.map((value) => (
                  <span
                    key={value}
                    className="gl"
                    title={label(value)}
                    style={{ bottom: `calc(${(100 * value) / max}% - 1px)` }}
                  />
                ))}
                {ticks.map((value) => (
                  <span
                    key={`label-${value}`}
                    className="ylab"
                    style={{ bottom: `calc(${(100 * value) / max}% - 7px)` }}
                  >
                    {label(value)}
                  </span>
                ))}
                {average != null && (
                  <span
                    className="trend-avg"
                    style={{ bottom: `calc(${(100 * average) / max}% - 1px)` }}
                  >
                    <b>均值 {label(average)}</b>
                  </span>
                )}
              </div>
              ) : (
                <p className="chart-empty-note" role="status">
                  该时间范围内没有已记录用量，仅保留可聚焦的日期列；切换范围或导入记录后显示坐标轴。
                </p>
              )}
              <div
                className={`bars${hovered != null ? " has-hover" : ""}`}
                role="group"
                aria-label={`每日${metric}用量柱状图`}
              >
                {overview.days.map((day, index) => {
                  const value = dayMetricValue(day, metric);
                  const bar = barHeightPct(value, day.cost.raw, max);
                  const flagged = flaggedValue(day, metric);
                  const flaggedHeight =
                    flagged == null || value == null || value <= 0
                      ? 0
                      : Math.min(100, Math.max(0, (100 * flagged) / value));
                  return (
                    <div
                      key={day.date}
                      role="button"
                      tabIndex={0}
                      className={`trend-col ${
                        hovered === day.date ? "hover" : ""
                      } ${dayHasMixedUnpriced(day, metric) ? "unpriced" : ""} ${
                        isWeekendDate(day.date) ? "weekend" : ""
                      } ${day.date === today ? "today" : ""} ${
                        day.date === today && todayFlash ? "today-flash" : ""
                      }`}
                      style={{ "--i": Math.min(index, 14) } as CSSProperties}
                      onMouseEnter={(e) => barTip.show(day.date, e.currentTarget)}
                      onMouseLeave={barTip.scheduleHide}
                      onFocus={(e) => barTip.show(day.date, e.currentTarget)}
                      onBlur={barTip.scheduleHide}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          barTip.hide();
                          return;
                        }
                        // Let nested controls (the tooltip action) receive
                        // their own native Enter/Space activation.
                        if (e.target !== e.currentTarget) return;
                        if (
                          e.key === "ArrowLeft" ||
                          e.key === "ArrowRight" ||
                          e.key === "Home" ||
                          e.key === "End"
                        ) {
                          const cols = Array.from(
                            e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(".trend-col") ?? [],
                          );
                          if (cols.length > 0) {
                            e.preventDefault();
                            const cur = cols.indexOf(e.currentTarget);
                            const nextIdx =
                              e.key === "Home"
                                ? 0
                                : e.key === "End"
                                  ? cols.length - 1
                                  : e.key === "ArrowRight"
                                    ? Math.min(cols.length - 1, cur + 1)
                                    : Math.max(0, cur - 1);
                            cols[nextIdx]?.focus();
                          }
                          return;
                        }
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          barTip.show(day.date, e.currentTarget);
                        }
                      }}
                      onClick={(e) => barTip.show(day.date, e.currentTarget)}
                      aria-label={trendColumnAriaLabel(day, metric)}
                    >
                      <i
                        className="fill"
                        style={{ height: `${Math.max(bar.height, bar.unpriced || (value ?? 0) > 0 ? 2 : 0)}%` }}
                      >
                        {day.cost.raw > 0 && (() => {
                          const total = Math.max(1, day.cost.raw);
                          const pOut = (100 * day.cost.output) / total;
                          const pIn = (100 * day.cost.uncached_input) / total;
                          const pCache = Math.max(0, 100 - pOut - pIn);
                          return (
                            <span className="trend-stack" aria-hidden="true">
                              <span className="seg seg-output" style={{ height: `${pOut}%` }} />
                              <span className="seg seg-input" style={{ height: `${pIn}%` }} />
                              <span className="seg seg-cache" style={{ height: `${pCache}%` }} />
                            </span>
                          );
                        })()}
                        {bar.unpriced && <span className="unp" />}
                        <span
                          className="flag"
                          style={{ height: `${flaggedHeight}%` }}
                        />
                      </i>
                      {hovered === day.date && (
                        <ChartTooltip
                          position={barTip.position}
                          onMouseEnter={barTip.cancelHide}
                          onMouseLeave={barTip.scheduleHide}
                          onFocus={barTip.cancelHide}
                          onBlur={barTip.scheduleHide}
                        >
                          <b>{day.date}</b>
                          <span>{formatDayReading(day, metric)}{metric === "tokens" && value != null ? " tokens" : ""}</span>
                          {metric !== "tokens" && <span>{formatDayReading(day, "tokens")}{day.cost.raw > 0 ? " tokens" : ""}</span>}
                          <span className="sep">
                            账本 / 解析异常 {label(flagged)}
                          </span>
                          {day.unpricedRaw != null && day.unpricedRaw > 0 && (
                            <span className="sep">
                              {formatChartNumber(day.unpricedRaw, "tokens")}{" "}
                              未定价 Token
                            </span>
                          )}
                          {onDrillDay && (
                            /^\d{4}-\d{2}-\d{2}$/.test(day.date) && (
                            <BareButton
                              type="button"
                              className="tooltip-action"
                              onClick={() => {
                                barTip.hide();
                                onDrillDay(day.date);
                              }}
                            >
                              查看当日会话 <Icon name="arrow" />
                            </BareButton>
                            )
                          )}
                        </ChartTooltip>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="labels">
                {overview.days.map((day, index) => {
                  const dates = overview.days.map((d) => d.date);
                  const count = dates.length;
                  const mobileLabeled =
                    count <= 6 ||
                    index === 0 ||
                    index === count - 1 ||
                    (index >= 4 &&
                      index <= count - 5 &&
                      index % Math.max(4, Math.ceil(count / 4)) === 0);
                  const labeled = isNarrow
                    ? mobileLabeled
                    : shouldLabelChartDay(day.date, dates);
                  return (
                    <span
                      key={day.date}
                      className={`tick ${labeled ? "" : "muted-tick"} ${
                        day.date === today ? "today-tick" : ""
                      }`}
                      title={formatChartDay(day.date)}
                    >
                      {formatChartDay(day.date)}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="chart-legend">
            <span>
              <i className="pt" style={{ background: "var(--color-cache)" }} />
              已缓存
            </span>
            <span>
              <i className="pt" style={{ background: "var(--color-input)" }} />
              未缓存
            </span>
            <span>
              <i className="pt" style={{ background: "var(--color-output)" }} />
              输出
            </span>
            {overview.days.some((day) => (flaggedValue(day, metric) ?? 0) > 0) && (
              <span>
                <i className="pt" style={{ background: "var(--color-warn-bar)" }} />
                账本 / 解析异常
              </span>
            )}
            {overview.days.some((day) => dayUnpricedRaw(day) > 0) && (
              <span>
                <i
                  className="pt"
                  style={{
                    background:
                      "repeating-linear-gradient(90deg,var(--warn),var(--warn) 3px,var(--bg-raised) 3px,var(--bg-raised) 6px)",
                  }}
                />
                未定价 Token
              </span>
            )}
            {average != null && (
              <span>
                <i
                  style={{
                    display: "inline-block",
                    width: 14,
                    height: 0,
                    borderTop: "1px dashed var(--accent)",
                    marginRight: 4,
                    verticalAlign: "3px",
                  }}
                />
                日均 {label(average)}
              </span>
            )}
            {mode !== "daily" && (
              <span>
                <i style={{ display: "inline-block", width: 14, height: 0, borderTop: "2px solid var(--color-output)", marginRight: 4, verticalAlign: "3px" }} />
                {mode === "cumulative"
                  ? `累计（0–${label(overlayMax)}）`
                  : "7 日均线"}
              </span>
            )}
          </div>
          </>
          )}
          {chartView === "calendar" && calendar.length > 0 && (
            <div className="heat-calendar">
              <p className="heat-title">用量日历（按日强度）</p>
              <div className="heat-grid" role="group" aria-label="每日用量强度日历">
                {calendar.map((cell, index) =>
                  cell.date ? (
                    <div
                      key={cell.date}
                      role="button"
                      tabIndex={0}
                      className={`heat-cell${hoveredHeat === cell.date ? " hot" : ""}${cell.value == null ? " unknown" : ""}`}
                      data-level={cell.level}
                      data-date={cell.date}
                      aria-label={`${cell.date} · ${readingForDate(cell.date)}${onDrillDay ? "，回车查看当日会话" : ""}`}
                      onMouseEnter={(e) => heatTip.show(cell.date!, e.currentTarget)}
                      onMouseLeave={heatTip.scheduleHide}
                      onFocus={(e) => heatTip.show(cell.date!, e.currentTarget)}
                      onBlur={heatTip.scheduleHide}
                      onClick={(e) => heatTip.show(cell.date!, e.currentTarget)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          heatTip.hide();
                          return;
                        }
                        if (e.target !== e.currentTarget) return;
                        if (
                          e.key === "ArrowLeft" ||
                          e.key === "ArrowRight" ||
                          e.key === "Home" ||
                          e.key === "End"
                        ) {
                          const cells = Array.from(
                            e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('.heat-cell[role="button"]') ?? [],
                          );
                          if (cells.length > 0) {
                            e.preventDefault();
                            const cur = cells.indexOf(e.currentTarget);
                            const nextIdx =
                              e.key === "Home"
                                ? 0
                                : e.key === "End"
                                  ? cells.length - 1
                                  : e.key === "ArrowRight"
                                    ? Math.min(cells.length - 1, cur + 1)
                                    : Math.max(0, cur - 1);
                            cells[nextIdx]?.focus();
                          }
                          return;
                        }
                        if (e.key === "Enter" && onDrillDay) {
                          heatTip.hide();
                          onDrillDay(cell.date!);
                        }
                      }}
                    >
                      {hoveredHeat === cell.date && (
                        <ChartTooltip
                          position={heatTip.position}
                          onMouseEnter={heatTip.cancelHide}
                          onMouseLeave={heatTip.scheduleHide}
                          onFocus={heatTip.cancelHide}
                          onBlur={heatTip.scheduleHide}
                        >
                          <b>{cell.date}</b>
                          <span>{readingForDate(cell.date)}</span>
                          {onDrillDay && (
                            <BareButton
                              type="button"
                              className="tooltip-action"
                              onClick={() => {
                                heatTip.hide();
                                onDrillDay(cell.date!);
                              }}
                            >
                              查看当日会话 <Icon name="arrow" />
                            </BareButton>
                          )}
                        </ChartTooltip>
                      )}
                    </div>
                  ) : (
                    <span
                      key={`blank-${index}`}
                      className="heat-cell empty"
                      aria-hidden="true"
                    />
                  ),
                )}
              </div>
              <div className="heat-scale">
                <span>低</span>
                {[0, 1, 2, 3, 4].map((level) => (
                  <i key={level} className={`heat-cell`} data-level={level} style={{ border: 0 }} />
                ))}
                <span>高</span>
              </div>
            </div>
          )}
          {srTable(
            "每日支出趋势",
            ["日期", metric, "账本 / 解析异常", "未定价 Token"],
            overview.days.map((day) => [
              day.date,
              formatDayReading(day, metric),
              label(flaggedValue(day, metric)),
              formatChartNumber(dayUnpricedRaw(day), "tokens"),
            ]),
          )}
        </>
      )}
    </Panel>
  );
}
