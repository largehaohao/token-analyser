import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  memo,
} from "react";
import { downloadCsv } from "./csv";
import {
  getTemps,
  getTempsHistory,
  type TempCpuDto,
  type TempGpuDto,
  type TempSampleDto,
  type TempsFeed,
} from "./api";
import {
  TEMP_DISPLAY_LIMITS,
  TEMP_PERIODS,
  WARM_MARGIN_C,
  filterSamplesByWindow,
  formatSampleTime,
  formatTemp,
  isStale,
  mergeTempSamples,
  readSeries,
  readingTone,
  worstGpuStatus,
  type TempPeriodId,
  type TempReadingTone,
} from "./hardware-temps";
import { Icon, Notice, Panel, SegmentedControl, srTable } from "./ui";
import { Button } from "./components/ui/button";
import { easeOutCubic, lerp, sameGapPattern } from "./motion";
import { THEME_CHANGE_EVENT } from "./theme-pref";
import { LegacyBadge as Badge } from "@/components/ui/legacy-badge";

const POLL_MS = 2000;
const HISTORY_SECONDS = 3600;
const TEMPS_PERIOD_KEY = "token-analyser:temps-period";

function readTempsPeriodPref(): TempPeriodId {
  try {
    const raw = Number(window.localStorage.getItem(TEMPS_PERIOD_KEY));
    if (TEMP_PERIODS.some((item) => item.id === raw)) return raw as TempPeriodId;
  } catch {
    // Ignore storage errors.
  }
  return 3600;
}
/** 实时柱状读数与历史曲线共用同一个温度刻度顶，方便上下对照。 */
const TEMP_SCALE_TOP = 110;

function scalePercent(value: number | null): number {
  if (value == null || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, (value / TEMP_SCALE_TOP) * 100));
}

const GPU_SENSORS = [
  { key: "edge", label: "核心", swatch: "blue" },
  { key: "junction", label: "热点", swatch: "orange" },
  { key: "memory", label: "显存", swatch: "violet" },
] as const;

const PERIOD_OPTIONS = TEMP_PERIODS.map((item) => ({
  id: String(item.id),
  label: item.label.replace(/^最近\s*/, ""),
}));

type SensorKey = (typeof GPU_SENSORS)[number]["key"];
type Swatch = (typeof GPU_SENSORS)[number]["swatch"];
type ChartPoint = { t: number; v: number | null };
type ChartSeries = {
  label: string;
  color: string;
  points: ChartPoint[];
  /** 停机线（°C）：有值时画同色虚线；CPU 系列不画。 */
  limit?: number | null;
};
type ChartPalette = {
  blue: string;
  orange: string;
  violet: string;
  grid: string;
  label: string;
  surface: string;
};
type LinkState = "unknown" | "up" | "down";
type Tightest = {
  margin: number;
  value: number;
  limit: number;
  sensor: string;
  gpuId: number;
};

const FALLBACK_PALETTE: ChartPalette = {
  blue: "#3b7ad0",
  orange: "#be6d21",
  violet: "#8b63be",
  grid: "#e5e9ef",
  label: "#7a8494",
  surface: "#ffffff",
};

function isAbortError(err: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      err instanceof DOMException &&
      err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

function toSample(feed: TempsFeed): TempSampleDto {
  return { timestamp: feed.timestamp, cpu: feed.cpu, gpus: feed.gpus };
}

function gpuById(gpus: TempGpuDto[], id: number): TempGpuDto | null {
  return gpus.find((gpu) => gpu.id === id) ?? null;
}

function newestSample(samples: TempSampleDto[]): TempSampleDto | null {
  let best: TempSampleDto | null = null;
  for (const sample of samples) {
    if (!best || sample.timestamp >= best.timestamp) best = sample;
  }
  return best;
}

function sensorLimit(gpu: TempGpuDto | null, key: SensorKey): number {
  const limit = gpu?.temperatures[key].limit;
  return limit != null && Number.isFinite(limit) && limit > 0
    ? limit
    : TEMP_DISPLAY_LIMITS[key];
}

function statusLabel(
  status: TempReadingTone | TempCpuDto["status"] | "partial",
): string {
  switch (status) {
    case "normal":
    case "available":
      return "温度正常";
    case "warm":
      return "温度偏热";
    case "over":
      return "温度超限";
    case "partial":
      return "部分读数";
    default:
      return "无读数";
  }
}

function pillClass(status: string): string {
  if (status === "normal" || status === "available") return "temps-pill-ok";
  if (status === "warm" || status === "partial") return "temps-pill-warm";
  if (status === "over") return "temps-pill-over";
  return "temps-pill-missing";
}

function formatGiB(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const digits = value >= 10 ? 1 : 2;
  return String(Number(value.toFixed(digits)));
}

/** 图片风格的短名：AMD Radeon RX 7900 XTX → RX 7900 XTX。 */
function shortGpuName(name: string | null | undefined): string | null {
  if (!name) return null;
  return name.replace(/^AMD Radeon\s+/i, "").trim() || name;
}



function formatClock(timestampSec: number): string {
  const date = new Date(timestampSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function marginLabel(value: number | null, limit: number): string {
  if (value == null || !Number.isFinite(value) || !Number.isFinite(limit)) return "—";
  return `${Math.max(0, Math.round(limit - value))}°C`;
}

/** 所有传感器里距离停机线最近的一路，是这一屏最该被看见的派生信息。 */
function tightestMargin(sample: TempSampleDto | null): Tightest | null {
  if (!sample) return null;
  let best: Tightest | null = null;
  for (const gpu of sample.gpus) {
    for (const sensor of GPU_SENSORS) {
      const value = gpu.temperatures[sensor.key].value;
      if (value == null || !Number.isFinite(value)) continue;
      const limit = sensorLimit(gpu, sensor.key);
      const margin = limit - value;
      if (!best || margin < best.margin) {
        best = {
          margin,
          value,
          limit,
          sensor: sensor.label,
          gpuId: gpu.id,
        };
      }
    }
  }
  return best;
}

function guardMessage(tone: string, sample: TempSampleDto | null, offline: boolean): string {
  if (!sample && offline) return "尚未取得任何采样。下方只列出停机线，不显示温度数字。";
  if (!sample || tone === "idle")
    return "正在确认采集。停机线如下，返回前不显示温度数字。";
  if (tone === "stale") return "上次采样已保留，温度数字可能已经过期。";
  const incomplete = sample.gpus.some((gpu) =>
    Object.values(gpu.temperatures).some((sensor) => sensor.value == null));
  const missing = incomplete ? "部分传感器暂无读数。" : "";
  if (tone === "over") return `告警：至少一路温度已超过停机线。${missing}`;
  if (tone === "warm")
    return `注意：至少一路温度距停机线不超过 ${WARM_MARGIN_C}°C。${missing}`;
  if (tone === "cpu-only") return "在线，已读取 CPU 温度。本机未报告 GPU 传感器。";
  if (tone === "missing") return "在线，但部分传感器没有读数，缺失项显示为 —。";
  if (sample.cpu.status !== "available")
    return "在线，CPU 读数不完整，缺失项显示为 —。";
  const count = sample.gpus.length;
  return `在线：${count === 2 ? "双卡" : `${count} 张显卡`}温度都在停机线以下。`;
}

function lastValue(points: ChartPoint[]): number | null {
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const value = points[i]?.v;
    if (value != null) return value;
  }
  return null;
}

function seriesStats(points: ChartPoint[]) {
  const values = points
    .map((point) => point.v)
    .filter((value): value is number => value != null && Number.isFinite(value));
  return {
    count: values.length,
    last: lastValue(points),
    min: values.length > 0 ? Math.min(...values) : null,
    max: values.length > 0 ? Math.max(...values) : null,
  };
}

function chartYMax(series: ChartSeries[]): number {
  let highest = 0;
  for (const line of series) {
    if (line.limit != null && Number.isFinite(line.limit)) {
      highest = Math.max(highest, line.limit);
    }
    for (const point of line.points) {
      if (point.v != null && Number.isFinite(point.v)) {
        highest = Math.max(highest, point.v);
      }
    }
  }
  return Math.max(TEMP_SCALE_TOP, Math.ceil((highest + 5) / 10) * 10);
}

function readPalette(): ChartPalette {
  if (typeof document === "undefined") return FALLBACK_PALETTE;
  const style = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) =>
    style.getPropertyValue(name).trim() || fallback;
  return {
    blue: pick("--chart-blue", FALLBACK_PALETTE.blue),
    orange: pick("--chart-orange", FALLBACK_PALETTE.orange),
    violet: pick("--chart-violet", FALLBACK_PALETTE.violet),
    grid: pick("--border", FALLBACK_PALETTE.grid),
    label: pick("--text-dim", FALLBACK_PALETTE.label),
    surface: pick("--bg-raised", FALLBACK_PALETTE.surface),
  };
}

function colorFor(palette: ChartPalette, swatch: Swatch): string {
  if (swatch === "blue") return palette.blue;
  if (swatch === "orange") return palette.orange;
  return palette.violet;
}

export function SystemTemperaturePage({
  now,
  refreshKey = 0,
  onTopMeta,
}: {
  now: number;
  refreshKey?: number;
  onTopMeta?: (meta: { devicePill?: string; windowPill?: string; hostPill?: string; statusText?: string; status?: "ok" | "idle" | "error" }) => void;
}) {
  const [samples, setSamples] = useState<TempSampleDto[]>([]);
  const [latest, setLatest] = useState<TempSampleDto | null>(null);
  const [link, setLink] = useState<LinkState>("unknown");
  const [error, setError] = useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [historySettled, setHistorySettled] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [pollSettled, setPollSettled] = useState(false);
  const [period, setPeriod] = useState<TempPeriodId>(readTempsPeriodPref);
  const [clock, setClock] = useState(() => Date.now());
  const [palette, setPalette] = useState<ChartPalette>(FALLBACK_PALETTE);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const historySeconds = Math.max(period, HISTORY_SECONDS);
  const lastPollRefresh = useRef(refreshKey);
  const lastHistoryRequest = useRef({ refreshKey, historyAttempt });
  const retriedHistoryScope = useRef<string | null>(null);
  const historyScope = `${historySeconds}:${refreshKey}`;

  useEffect(() => {
    setClock((current) => (now > current ? now : current));
  }, [now]);

  useEffect(() => {
    const id = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setPalette(readPalette());
    // 主题切换后 CSS 变量已换，但 canvas 不会自动重读色板。
    const onThemeChange = () => setPalette(readPalette());
    // applyTheme dispatches on window; window-dispatched events do not reach document.
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
  }, []);

  useEffect(() => {
    let stopped = false;
    const pollController = new AbortController();
    let busy = false;
    const refresh = lastPollRefresh.current !== refreshKey;
    lastPollRefresh.current = refreshKey;

    const poll = async (force = false) => {
      // A hidden tab keeps readable data but stops generating requests.
      if (stopped || busy || (!force && document.visibilityState === "hidden")) return;
      busy = true;
      try {
        const feed = await getTemps(pollController.signal, force);
        if (stopped) return;
        if (feed.url) setSourceUrl(feed.url);
        if (feed.connected) {
          const sample = toSample(feed);
          setLatest((prev) =>
            !prev || sample.timestamp >= prev.timestamp ? sample : prev,
          );
          setSamples((current) => mergeTempSamples(current, [sample]));
          setLink("up");
          setError(null);
        } else {
          setLink("down");
          setError(feed.error ?? null);
        }
      } catch (err: unknown) {
        if (stopped || isAbortError(err)) return;
        setLink("down");
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        busy = false;
        if (!stopped) setPollSettled(true);
      }
    };

    function onVisibilityChange() {
      if (document.visibilityState === "visible") void poll();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    void poll(refresh);
    const intervalId = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      pollController.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearInterval(intervalId);
    };
  }, [refreshKey]);

  // History and live polling use separate state. A single effect owns the
  // selected history window, including retries and manual refreshes.
  useEffect(() => {
    const controller = new AbortController();
    const refresh = lastHistoryRequest.current.refreshKey !== refreshKey ||
      lastHistoryRequest.current.historyAttempt !== historyAttempt;
    lastHistoryRequest.current = { refreshKey, historyAttempt };
    setHistorySettled(false);
    setHistoryError(null);
    void getTempsHistory(historySeconds, controller.signal, refresh)
      .then((feed) => {
        if (controller.signal.aborted) return;
        if (feed.url) setSourceUrl(feed.url);
        if (!feed.connected || feed.samples.length === 0) {
          setHistoryError(feed.connected ? "该窗口没有历史采样" : (feed.error ?? "采集源不可达"));
          return;
        }
        setSamples((current) => mergeTempSamples(feed.samples, current));
        const newest = newestSample(feed.samples);
        if (newest) setLatest((previous) => !previous || newest.timestamp > previous.timestamp ? newest : previous);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && !isAbortError(error)) {
          setHistoryError(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setHistorySettled(true);
      });
    return () => controller.abort();
  }, [historySeconds, refreshKey, historyAttempt]);

  function retryHistory() {
    retriedHistoryScope.current = historyScope;
    setHistoryAttempt((value) => value + 1);
  }

  useEffect(() => {
    if (link === "up" && historySettled && historyError != null && retriedHistoryScope.current !== historyScope) {
      retriedHistoryScope.current = historyScope;
      setHistoryAttempt((value) => value + 1);
    }
  }, [link, historySettled, historyError, historyScope]);

  const nowSec = Math.max(clock / 1000, latest?.timestamp ?? 0);
  // Charts only need to move when a new sample can arrive; quantising keeps a
  // 1s status clock from forcing three full canvas redraws every second.
  const chartNowSec = Math.ceil(nowSec / 2) * 2;
  const windowed = useMemo(
    () => filterSamplesByWindow(samples, chartNowSec, period),
    [samples, chartNowSec, period],
  );
  const ageStale = latest != null && isStale(latest.timestamp, clock);
  const live = latest != null && link !== "down" && !ageStale;
  const retained =
    latest != null && !live && pollSettled && (ageStale || link === "down");
  const offline = latest == null && historySettled && pollSettled;
  const loading = !latest && !offline;

  // Before the first sample we only reserve two neutral placeholders. Once the
  // hardware is known, the page follows the real device list instead of
  // pretending every host has exactly two GPUs.
  const gpuIds = useMemo(
    () =>
      // Before the first sample, reserve two neutral placeholders. Once the
      // hardware is known, follow the real device list — including a
      // confirmed empty list on CPU-only hosts.
      latest ? latest.gpus.map((gpu) => gpu.id).sort((a, b) => a - b) : [0, 1],
    [latest],
  );
  const gpuStatus =
    latest && latest.gpus.length === 0
      ? latest.cpu.status !== "missing" ? "cpu-only" : "missing"
      : worstGpuStatus(latest ? latest.gpus.map((gpu) => gpu.status) : []);
  const guardTone = !latest
    ? "idle"
    : ageStale || link === "down"
      ? "stale"
      : gpuStatus;
  const guardGpu = gpuById(latest?.gpus ?? [], gpuIds[0] ?? 0);
  const tightest = useMemo(() => tightestMargin(latest), [latest]);
  const ageSec =
    latest != null ? Math.max(0, Math.round(nowSec - latest.timestamp)) : null;

  const makeGpuSeries = (id: number): ChartSeries[] => {
    const gpu = gpuById(latest?.gpus ?? [], id);
    return GPU_SENSORS.map((sensor) => ({
      label: sensor.label,
      color: colorFor(palette, sensor.swatch),
      limit: sensorLimit(gpu, sensor.key),
      points: readSeries(
        windowed,
        (sample) =>
          gpuById(sample.gpus, id)?.temperatures[sensor.key].value ?? null,
      ),
    }));
  };
  // Memoize by chart-relevant inputs: the one-second status clock must not
  // allocate new series and restart the 280ms canvas morph every tick.
  const gpuSeriesKey = `${windowed.length}:${windowed.at(-1)?.timestamp ?? 0}:${latest?.gpus.map((gpu) => `${gpu.id}:${gpu.status}`).join(",") ?? ""}:${palette.blue}:${palette.orange}:${palette.violet}:${gpuIds.join(",")}`;
  const gpuSeriesMap = useMemo(() => {
    const byId = new Map<number, ChartSeries[]>();
    for (const id of gpuIds) byId.set(id, makeGpuSeries(id));
    return byId;
    // gpuSeriesKey captures every input used by makeGpuSeries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gpuSeriesKey]);
  const gpuSeries = (id: number): ChartSeries[] => gpuSeriesMap.get(id) ?? [];
  const cpuSeries: ChartSeries[] = useMemo(() => [
    {
      label: "Tctl",
      color: palette.blue,
      points: readSeries(windowed, (sample) => sample.cpu.temperatures.tctl.value),
    },
    {
      label: "Tccd1",
      color: palette.violet,
      points: readSeries(
        windowed,
        (sample) => sample.cpu.temperatures.tccd1.value,
      ),
    },
  ], [windowed, palette.blue, palette.violet]);

  const hostLabel = useMemo(() => {
    if (!sourceUrl) return undefined;
    try {
      return new URL(sourceUrl).hostname;
    } catch {
      return undefined;
    }
  }, [sourceUrl]);

  const gpuCount = latest ? latest.gpus.length : null;
  const devicePillText =
    gpuCount == null ? "GPU + CPU" : gpuCount === 0 ? "仅 CPU" : `${gpuCount} × GPU + CPU`;
  const statusPillText = `${live ? "实时采样" : retained ? "已过期" : offline ? "未连接" : "读取中"} · ${
    latest ? formatClock(latest.timestamp) : "尚未采样"
  } · ${ageSec != null ? `${ageSec} 秒前` : "每 2 秒刷新"}`;

  const pillStatus = live ? "ok" : offline ? "error" : "idle";

  useEffect(() => {
    onTopMeta?.({
      devicePill: devicePillText,
      hostPill: hostLabel,
      statusText: statusPillText,
      status: pillStatus,
    });
  }, [onTopMeta, devicePillText, hostLabel, statusPillText, pillStatus]);

  return (
    <main
      className="overview temps-page"
      data-testid="temps-page"
      aria-busy={loading || undefined}
    >

      {loading && <Notice tone="info">正在读取温度…</Notice>}
      {offline && (
        <div data-testid="temps-banner">
          <Notice tone="error">
            连接中断{error ? `（${error}）` : ""}。没有可用采样，页面不会填入示例温度。
          </Notice>
        </div>
      )}
      {retained && (
        <div data-testid="temps-banner">
          <Notice tone="warning">
            连接中断{error ? `（${error}）` : ""}。以下为上次成功采样，已标记为已过期。
          </Notice>
        </div>
      )}
      {historyError != null && (
        <Notice
          tone="warning"
          action={
            <Button type="button" variant="outline" size="sm" onClick={retryHistory}>
              重试历史数据
            </Button>
          }
        >
          历史温度读取失败（{historyError}）。实时采样不受影响，可重试所选窗口的历史数据。
        </Notice>
      )}

      <section
        className={`temps-guard temps-guard-${guardTone}`}
        aria-label="温度保护"
      >
        <div className="temps-guard-main">
          <span className="temps-guard-icon" aria-hidden="true">
            <Icon
              name={
                guardTone === "over" ||
                guardTone === "warm" ||
                guardTone === "stale" ||
                offline
                  ? "warning"
                  : "check"
              }
            />
          </span>
          <div className="temps-guard-text">
            <p className="temps-guard-copy">
              {guardMessage(guardTone, latest, offline)}
            </p>
            {latest && latest.gpus.length > 0 && (
              <p className="temps-guard-limits">
                GPU 停机保护线：
                {(["edge", "junction", "memory"] as const)
                  .map((key, index) => `${GPU_SENSORS[index]!.label.split(" ")[0]} ${sensorLimit(guardGpu, key)}°C`)
                  .join(" · ")}
              </p>
            )}
          </div>
        </div>
        <div className="temps-guard-side">
          {latest && latest.gpus.length === 0 ? null : tightest ? (
            <Badge variant="outline"
              className={`temps-margin-chip ${
                tightest.margin <= 0
                  ? "is-over"
                  : tightest.margin <= WARM_MARGIN_C
                    ? "is-warm"
                    : "is-ok"
              }`}
            >
              最紧余量 <b>{marginLabel(tightest.value, tightest.limit)}</b>
              <span className="temps-margin-detail">
                GPU {tightest.gpuId} · {tightest.sensor} {formatTemp(tightest.value, 0)}°C
              </span>
            </Badge>
          ) : null}
        </div>
      </section>

      <section className="temps-section" aria-label="实时读数">
        <div className="temps-section-head">
          <h2 className="temps-section-title">实时读数</h2>
          <p className="temps-section-meta" title={sourceUrl ?? undefined}>
            <Icon name="clock" /> Prometheus · 2s 轮询
          </p>
        </div>
        <div className="temps-gpu-grid">
          {gpuIds.map((id) => (
            <GpuCard
              key={id}
              id={id}
              gpu={latest ? gpuById(latest.gpus, id) : null}
              stale={retained}
            />
          ))}
        </div>
        <CpuCard cpu={latest?.cpu ?? null} live={live} stale={retained} />
      </section>

      <section className="cs-card temps-history" aria-label="温度历史">
        <div className="cs-card-header temps-history-head">
          <div>
            <h2 className="cs-card-title">多传感器温度历史曲线</h2>
          </div>
          <div className="temps-period">
            <span className="filter-label">时间范围</span>
            <SegmentedControl
              className="temps-period-control"
              label="温度历史时间范围"
              value={String(period)}
              options={PERIOD_OPTIONS}
              onChange={(id) => {
                const next = Number(id);
                if (TEMP_PERIODS.some((item) => item.id === next)) {
                  setPeriod(next as TempPeriodId);
                  try {
                    window.localStorage.setItem(TEMPS_PERIOD_KEY, String(next));
                  } catch {
                    // Ignore storage errors.
                  }
                }
              }}
            />
            {windowed.length > 0 && (
              <button
                type="button"
                className="turn-export-btn"
                title="导出当前时间范围的温度采样为 CSV"
                onClick={() => {
                  const header = [
                    "timestamp",
                    "cpu_tctl_c",
                    "cpu_tccd1_c",
                    ...gpuIds.flatMap((id) => [
                      `gpu${id}_edge_c`,
                      `gpu${id}_junction_c`,
                      `gpu${id}_memory_c`,
                    ]),
                  ];
                  const rows = windowed.map((sample) => [
                    new Date(sample.timestamp * 1000).toISOString(),
                    sample.cpu.temperatures.tctl.value ?? "",
                    sample.cpu.temperatures.tccd1.value ?? "",
                    ...gpuIds.flatMap((id) => {
                      const gpu = gpuById(sample.gpus, id);
                      return [
                        gpu?.temperatures.edge.value ?? "",
                        gpu?.temperatures.junction.value ?? "",
                        gpu?.temperatures.memory.value ?? "",
                      ];
                    }),
                  ]);
                  downloadCsv(`system-temps-${period}s.csv`, header, rows);
                }}
              >
                导出 CSV
              </button>
            )}
          </div>
        </div>
        <div className="temps-chart-grid">
          {gpuIds.map((id) => (
            <TempChart
              key={id}
              title={`GPU ${id}`}
              palette={palette}
              startSec={chartNowSec - period}
              endSec={chartNowSec}
              series={gpuSeries(id)}
            />
          ))}
          <TempChart
            title="CPU"
            palette={palette}
            digits={1}
            startSec={chartNowSec - period}
            endSec={chartNowSec}
            series={cpuSeries}
          />
        </div>
      </section>
    </main>
  );
}

const GpuCard = memo(GpuCardView);

function GpuCardView({
  id,
  gpu,
  stale,
}: {
  id: number;
  gpu: TempGpuDto | null;
  stale: boolean;
}) {
  const status = gpu?.status ?? "missing";
  const fanStopped = gpu?.fan_rpm === 0;
  return (
    <Panel role="article"
      className="temps-gpu-card"
      data-testid={`temps-gpu-${id}`}
      data-stale={stale || undefined}
      aria-label={`GPU ${id}`}
    >
      <header className="temps-card-head">
        <div className="temps-card-title">
          <div>
            <h2>
              GPU {id}
              {gpu?.name ? ` · ${shortGpuName(gpu.name)}` : ""}
            </h2>
            <p className="temps-card-meta">{gpu?.card ?? "—"}</p>
          </div>
        </div>
        <div className="temps-card-flags">
          {stale && <Badge variant="outline" className="temps-stale-tag">数据已过期</Badge>}
          <Badge variant="outline" className={`temps-pill ${pillClass(status)}`}>
            {statusLabel(status)}
          </Badge>
        </div>
      </header>
      <div className="temps-sensors temps-sensors-columns">
        {GPU_SENSORS.map((sensor) => {
          const reading = gpu?.temperatures[sensor.key] ?? null;
          const value = reading?.value ?? null;
          const limit = sensorLimit(gpu, sensor.key);
          const tone = readingTone(value, limit);
          return (
            <div key={sensor.key} className="temps-sensor">
              <span className="temps-sensor-label">
                <i
                  className={`temps-dot temps-dot-${sensor.swatch}`}
                  aria-hidden="true"
                />
                {sensor.label}
              </span>
              <p
                className={`temps-sensor-value temps-value-${tone}`}
                data-testid={`temps-gpu-${id}-${sensor.key}`}
              >
                {formatTemp(value, 0)}
                {value != null && <span className="temps-sensor-unit">°C</span>}
              </p>
              <div
                className={`temps-meter temps-meter-${sensor.swatch} temps-meter-${tone}`}
                style={
                  {
                    "--fill": `${scalePercent(value)}%`,
                    "--limit": `${scalePercent(limit)}%`,
                    "--warm-start": `${scalePercent(limit - WARM_MARGIN_C)}%`,
                  } as CSSProperties
                }
                role={value == null ? undefined : "meter"}
                aria-label={value == null ? undefined : `${sensor.label}温度`}
                aria-valuemin={value == null ? undefined : 0}
                aria-valuemax={value == null ? undefined : TEMP_SCALE_TOP}
                aria-valuenow={
                  value == null
                    ? undefined
                    : Math.min(TEMP_SCALE_TOP, Math.max(0, value))
                }
                aria-valuetext={
                  value == null
                    ? undefined
                    : `${formatTemp(value, 0)} 摄氏度，共用刻度 0 到 ${TEMP_SCALE_TOP} 摄氏度，停机线 ${limit} 摄氏度，余量 ${marginLabel(value, limit)}`
                }
              >
                <span className="temps-meter-fill" />
                <span className="temps-meter-limit" aria-hidden="true" />
              </div>
              <span className="temps-sensor-range">
                <span>停机线 {limit}°C</span>
                <span className={value == null ? "is-missing" : undefined}>
                  余量 {marginLabel(value, limit)}
                </span>
              </span>
            </div>
          );
        })}
      </div>
      <dl className="temps-stats">
        <div>
          <dt>风扇</dt>
          <dd>
            {gpu && gpu.fan_rpm != null
              ? `${formatTemp(gpu.fan_rpm, 0)} RPM`
              : "—"}
            {fanStopped && <span className="temps-stat-flag">停转</span>}
          </dd>
        </div>
        <div>
          <dt>功耗 / 上限</dt>
          <dd>
            {gpu && gpu.power_w != null
              ? `${formatTemp(gpu.power_w, 0)} W`
              : "—"}
            {gpu?.power_cap_w != null && (
              <small className="temps-stat-sub">
                / {formatTemp(gpu.power_cap_w, 0)} W
                {gpu.power_w != null && gpu.power_cap_w > 0
                  ? ` (${Math.round((100 * gpu.power_w) / gpu.power_cap_w)}%)`
                  : ""}
              </small>
            )}
          </dd>
        </div>
        <div>
          <dt>负载</dt>
          <dd>
            {gpu && gpu.utilization != null
              ? `${formatTemp(gpu.utilization, 0)} %`
              : "—"}
          </dd>
        </div>
        <div>
          <dt>显存</dt>
          <dd>
            {gpu && gpu.vram_used_gib != null
              ? `${formatGiB(gpu.vram_used_gib)} GiB`
              : "—"}
            {gpu?.vram_total_gib != null && (
              <small className="temps-stat-sub">
                / {formatGiB(gpu.vram_total_gib)} GiB
                {gpu.vram_used_gib != null && gpu.vram_total_gib > 0
                  ? ` (${Math.round((100 * gpu.vram_used_gib) / gpu.vram_total_gib)}%)`
                  : ""}
              </small>
            )}
          </dd>
        </div>
      </dl>
    </Panel>
  );
}

const CpuCard = memo(CpuCardView);

function CpuCardView({
  cpu,
  live,
  stale,
}: {
  cpu: TempCpuDto | null;
  live: boolean;
  stale: boolean;
}) {
  const status = cpu?.status ?? "missing";
  const rows = [
    {
      key: "tctl",
      label: "控温 · Tctl",
      swatch: "blue",
      value: cpu?.temperatures.tctl.value ?? null,
    },
    {
      key: "tccd1",
      label: "芯粒 · Tccd1",
      swatch: "violet",
      value: cpu?.temperatures.tccd1.value ?? null,
    },
  ];
  const monitoring = live && status === "available";
  return (
    <Panel role="region"
      className="temps-cpu-card"
      data-stale={stale || undefined}
      aria-label="CPU 温度"
    >
      <div className="temps-cpu-id">
        <span className="temps-cpu-id-icon" aria-hidden="true">
          <Icon name="cpu" />
        </span>
        <div className="temps-cpu-id-copy">
          <div className="temps-cpu-id-title">
            <h2>{cpu?.name ?? "CPU"}</h2>
            <Badge variant="outline"
              className={`temps-pill ${
                stale
                  ? "temps-pill-stale"
                  : monitoring
                    ? "temps-pill-ok"
                    : pillClass(status)
              }`}
            >
              {stale ? "数据已过期" : monitoring ? "实时监测" : statusLabel(status)}
            </Badge>
          </div>
          <p className="temps-cpu-id-sub">k10temp 传感器 · 控温基准 Tctl 与 CCD 芯粒实时读数</p>
        </div>
      </div>
      <div className="temps-cpu-grid">
        {rows.map((row) => (
          <div key={row.key} className="temps-sensor temps-cpu-sensor">
            <div className="temps-cpu-sensor-top">
              <span className="temps-sensor-label">
                <i
                  className={`temps-dot temps-dot-${row.swatch}`}
                  aria-hidden="true"
                />
                {row.label}
              </span>
              <p
                className="temps-sensor-value temps-sensor-value-cpu"
                data-testid={`temps-cpu-${row.key}`}
              >
                {formatTemp(row.value, 1)}
                {row.value != null && (
                  <span className="temps-sensor-unit">°C</span>
                )}
              </p>
            </div>
            <div className="temps-cpu-sensor-track" aria-hidden="true">
              <span
                className={`temps-cpu-sensor-fill is-${row.swatch}`}
                style={{ width: `${row.value != null ? Math.min(100, Math.max(0, (row.value / 95) * 100)) : 0}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}

const TempChart = memo(TempChartView);

function TempChartView({
  title,
  series,
  startSec,
  endSec,
  palette,
  digits = 0,
}: {
  title: string;
  series: ChartSeries[];
  startSec: number;
  endSec: number;
  palette: ChartPalette;
  /** 浮层与摘要的小数位：GPU 整数、CPU 一位，与卡片数值一致。 */
  digits?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hoverRef = useRef<{ index: number; x: number } | null>(null);
  const [hover, setHover] = useState<{
    index: number;
    x: number;
    flip: boolean;
  } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const grid = series[0]?.points ?? [];
  const hasPoint = series.some((line) =>
    line.points.some((point) => point.v != null),
  );
  const primary = seriesStats(grid);
  const yMax = chartYMax(series);
  const hasLimits = series.some((line) => line.limit != null);
  const spanSec = Math.max(1, endSec - startSec);
  // 超过半天的窗口只写 HH:MM:SS 会分不清是哪一天，读数里补上日期。
  const longWindow = spanSec >= 12 * 3600;
  const readoutTime = (t: number) =>
    longWindow ? formatSampleTime(t) : formatClock(t);

  // 画布始终画“当前显示值”：新采样到达时按索引插值过渡（窗口滑动、数值
  // 变化都平滑），缺失读数不参与插值，网格形状变化则直接落位。
  const displayRef = useRef<{
    series: ChartSeries[];
    startSec: number;
    endSec: number;
    yMax: number;
  } | null>(null);
  const morphFrame = useRef<number | null>(null);

  const drawRef = useRef<() => void>(() => {});
  drawRef.current = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const shown = displayRef.current ?? { series, startSec, endSec, yMax };
    drawTempChart(
      canvas,
      shown.series,
      shown.startSec,
      shown.endSec,
      palette,
      shown.yMax,
      hoverRef.current,
    );
  };
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawRef.current();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => drawRef.current());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const target = { series, startSec, endSec, yMax };
    const previous = displayRef.current;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const morphable =
      previous != null &&
      !reduced &&
      previous.series.length === series.length &&
      series.every((line, s) =>
        sameGapPattern(
          previous.series[s]!.points.map((point) => point.v),
          line.points.map((point) => point.v),
        ),
      );
    if (!morphable) {
      displayRef.current = target;
      drawRef.current();
      return;
    }
    const from = previous;
    const start = performance.now();
    const duration = 280;
    const step = (time: number) => {
      const eased = easeOutCubic(Math.min(1, (time - start) / duration));
      displayRef.current = {
        startSec: lerp(from.startSec, startSec, eased),
        endSec: lerp(from.endSec, endSec, eased),
        yMax: lerp(from.yMax, yMax, eased),
        series: series.map((line, s) => ({
          ...line,
          points: line.points.map((point, i) => {
            const prev = from.series[s]!.points[i]!;
            return {
              t: lerp(prev.t, point.t, eased),
              v:
                point.v == null || prev.v == null
                  ? point.v
                  : lerp(prev.v, point.v, eased),
            };
          }),
        })),
      };
      drawRef.current();
      if (time - start < duration) {
        morphFrame.current = requestAnimationFrame(step);
      }
    };
    morphFrame.current = requestAnimationFrame(step);
    return () => {
      if (morphFrame.current != null) cancelAnimationFrame(morphFrame.current);
    };
  }, [series, startSec, endSec, palette, yMax]);

  function showIndex(index: number, announce = false) {
    const canvas = canvasRef.current;
    const sample = grid[index];
    if (!canvas || !sample) return;
    const plotW = canvas.clientWidth - CHART_PAD.l - CHART_PAD.r;
    if (plotW <= 0) return;
    const span = Math.max(1, endSec - startSec);
    const x = Math.max(
      CHART_PAD.l,
      Math.min(
        canvas.clientWidth - CHART_PAD.r,
        CHART_PAD.l + ((sample.t - startSec) / span) * plotW,
      ),
    );
    hoverRef.current = { index, x };
    drawRef.current();
    setHover({ index, x, flip: x > canvas.clientWidth * 0.6 });
    if (announce) {
      setAnnouncement(
        `${longWindow ? formatSampleTime(sample.t) : axisClock(sample.t, spanSec)}，${series
          .map((line) => {
            const value = line.points[index]?.v ?? null;
            return `${line.label} ${value == null ? "无读数" : `${formatTemp(value, digits)} 摄氏度`}`;
          })
          .join("，")}`,
      );
    }
  }

  function clearHover() {
    if (!hoverRef.current) return;
    hoverRef.current = null;
    drawRef.current();
    setHover(null);
  }

  /** 指针位置 → 最近采样。所有 series 共用同一份采样网格，索引互通。 */
  function handlePointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas || grid.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const pointerX = event.clientX - rect.left;
    const plotW = canvas.clientWidth - CHART_PAD.l - CHART_PAD.r;
    if (plotW <= 0) return;
    const span = Math.max(1, endSec - startSec);
    const t = startSec + ((pointerX - CHART_PAD.l) / plotW) * span;
    let low = 0;
    let high = grid.length - 1;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if ((grid[mid]?.t ?? 0) < t) low = mid;
      else high = mid;
    }
    const before = grid[low]!;
    const after = grid[high]!;
    showIndex(Math.abs(before.t - t) <= Math.abs(after.t - t) ? low : high);
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (grid.length === 0) return;
    if (event.key === "Escape") {
      clearHover();
      return;
    }
    const current = hover?.index ?? grid.length - 1;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = Math.max(0, current - 1);
    else if (event.key === "ArrowRight")
      next = Math.min(grid.length - 1, current + 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = grid.length - 1;
    else return;
    event.preventDefault();
    showIndex(next, true);
  }

  const hoverTime = hover != null ? grid[hover.index]?.t : null;
  const valueText = (value: number | null) =>
    value == null ? "—" : formatTemp(value, digits);
  const valueWithUnit = (value: number | null) =>
    value == null ? "—" : `${formatTemp(value, digits)}°C`;

  return (
    <Panel role="article" className="temps-chart" aria-label={`${title} 温度曲线`}>
      <header className="temps-chart-head">
        <h3>{title}</h3>
        <span className="temps-chart-stats">
          {hasPoint
            ? `当前 ${valueWithUnit(primary.last)} · 峰值 ${valueWithUnit(primary.max)}`
            : "暂无可用采样"}
        </span>
      </header>
      <div
        className="temps-chart-body temps-chart-canvas-wrap"
        role="group"
        tabIndex={0}
        aria-label={`${title} 温度曲线。用左右方向键查看采样，Home 与 End 跳到两端，Escape 关闭读数。`}
        onKeyDown={handleKeyDown}
        onBlur={clearHover}
      >
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          onPointerDown={handlePointerMove}
          onPointerMove={handlePointerMove}
          onPointerLeave={(event) => {
            // 触摸抬起时浏览器会补发 pointerleave；保留读数让用户看清楚。
            if (event.pointerType !== "touch") clearHover();
          }}
        />
        {hover != null && hoverTime != null && (
          <div
            className={`temps-tooltip${hover.flip ? " temps-tooltip-flip" : ""}`}
            style={{ left: hover.x }}
            aria-hidden="true"
          >
            <b className="temps-tooltip-time">{readoutTime(hoverTime)}</b>
            {series.map((line) => {
              const value = line.points[hover.index]?.v ?? null;
              return (
                <span className="temps-tooltip-row" key={line.label}>
                  <i style={{ background: line.color }} />
                  <span className="temps-tooltip-label">{line.label}</span>
                  <b>{value == null ? "—" : `${formatTemp(value, digits)}°C`}</b>
                </span>
              );
            })}
          </div>
        )}
        {!hasPoint && <p className="temps-chart-empty">此范围没有采样</p>}
      </div>
      <footer className="temps-chart-foot">
        <ul className="temps-legend">
          {series.map((line) => (
            <li key={line.label}>
              <span className="temps-swatch" style={{ background: line.color }} />
              {line.label}
            </li>
          ))}
          {hasLimits && (
            <li className="temps-legend-limit">
              <span className="temps-swatch-dashed" aria-hidden="true" />
              停机线
            </li>
          )}
        </ul>
        <span className="temps-chart-range">
          {formatClock(startSec).slice(0, 5)} — {formatClock(endSec).slice(0, 5)}
        </span>
      </footer>
      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>
      <p className="visually-hidden">
        {title}。纵轴 0 到 {yMax}°C。
        {series.map((line) => `${line.label} ${formatTemp(lastValue(line.points), digits)}°C`).join("，")}
        。
      </p>
      {srTable(
        `${title} 温度历史摘要`,
        ["传感器", "当前 (°C)", "区间最低 (°C)", "区间最高 (°C)", "采样数"],
        series.map((line) => {
          const stats = seriesStats(line.points);
          return [
            line.label,
            valueText(stats.last),
            valueText(stats.min),
            valueText(stats.max),
            String(stats.count),
          ];
        }),
      )}
    </Panel>
  );
}

const CHART_PAD = { l: 38, r: 12, t: 20, b: 24 };

function drawTempChart(
  canvas: HTMLCanvasElement,
  series: ChartSeries[],
  startSec: number,
  endSec: number,
  palette: ChartPalette,
  yMax: number,
  hover?: { index: number; x: number } | null,
) {
  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight || 168;
  if (cssW < 8) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const nextW = Math.max(1, Math.round(cssW * dpr));
  const nextH = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== nextW || canvas.height !== nextH) {
    canvas.width = nextW;
    canvas.height = nextH;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const plotW = cssW - CHART_PAD.l - CHART_PAD.r;
  const plotH = cssH - CHART_PAD.t - CHART_PAD.b;
  const span = Math.max(1, endSec - startSec);
  const xOf = (t: number) => CHART_PAD.l + ((t - startSec) / span) * plotW;
  const yOf = (value: number) =>
    CHART_PAD.t + (1 - Math.min(yMax, Math.max(0, value)) / yMax) * plotH;

  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.lineWidth = 1;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const tick of [0, yMax / 2, yMax]) {
    const y = yOf(tick);
    ctx.strokeStyle = palette.grid;
    ctx.beginPath();
    ctx.moveTo(CHART_PAD.l, y);
    ctx.lineTo(cssW - CHART_PAD.r, y);
    ctx.stroke();
    ctx.fillStyle = palette.label;
    ctx.fillText(String(Math.round(tick)), CHART_PAD.l - 6, y);
  }
  ctx.save();
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = palette.label;
  ctx.textAlign = "right";
  ctx.fillText("°C", CHART_PAD.l - 6, CHART_PAD.t / 2);
  ctx.restore();

  // 各传感器的停机线：同色虚线 + 右端数值，给曲线一个可读参照。
  const limitLabels: { y: number; text: string; color: string }[] = [];
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.lineWidth = 1;
  for (const line of series) {
    if (line.limit == null || !Number.isFinite(line.limit)) continue;
    const y = yOf(line.limit);
    ctx.strokeStyle = line.color;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.moveTo(CHART_PAD.l, y);
    ctx.lineTo(cssW - CHART_PAD.r, y);
    ctx.stroke();
    limitLabels.push({
      y,
      text: `${Math.round(line.limit)}°`,
      color: line.color,
    });
  }
  ctx.restore();
  ctx.save();
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  let lastLabelY = -Infinity;
  for (const label of limitLabels.sort((a, b) => a.y - b.y)) {
    if (label.y - lastLabelY < 14) continue;
    const y = Math.max(label.y - 2, lastLabelY + 13);
    ctx.fillStyle = label.color;
    ctx.globalAlpha = 0.9;
    ctx.fillText(label.text, cssW - CHART_PAD.r - 2, y);
    lastLabelY = y;
  }
  ctx.restore();

  ctx.lineWidth = 1.75;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const line of series) {
    ctx.strokeStyle = line.color;
    ctx.fillStyle = line.color;
    let segment: { x: number; y: number }[] = [];
    const flush = () => {
      if (segment.length === 1) {
        const point = segment[0]!;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (segment.length > 1) {
        ctx.beginPath();
        ctx.moveTo(segment[0]!.x, segment[0]!.y);
        for (let i = 1; i < segment.length; i += 1)
          ctx.lineTo(segment[i]!.x, segment[i]!.y);
        ctx.stroke();
      }
      segment = [];
    };
    for (const point of line.points) {
      if (point.v == null) flush();
      else segment.push({ x: xOf(point.t), y: yOf(point.v) });
    }
    flush();
  }

  // 悬停准线 + 各系列读数点；具体数值由 DOM 浮层展示。
  if (hover) {
    ctx.save();
    ctx.strokeStyle = palette.label;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hover.x, CHART_PAD.t);
    ctx.lineTo(hover.x, cssH - CHART_PAD.b);
    ctx.stroke();
    ctx.restore();
    for (const line of series) {
      const value = line.points[hover.index]?.v;
      if (value == null) continue;
      ctx.beginPath();
      ctx.arc(hover.x, yOf(value), 3.2, 0, Math.PI * 2);
      ctx.fillStyle = line.color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = palette.surface;
      ctx.stroke();
    }
  }

  ctx.fillStyle = palette.label;
  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textBaseline = "top";
  const labelY = cssH - 16;
  ctx.textAlign = "left";
  ctx.fillText(axisClock(startSec, span), CHART_PAD.l, labelY);
  ctx.textAlign = "center";
  ctx.fillText(
    axisClock((startSec + endSec) / 2, span),
    CHART_PAD.l + plotW / 2,
    labelY,
  );
  ctx.textAlign = "right";
  ctx.fillText(axisClock(endSec, span), cssW - CHART_PAD.r, labelY);
}

/**
 * 短窗口只标时刻；跨半天的窗口补日期，7 天窗口只留日期，
 * 否则三处刻度会显示成三个几乎相同的 HH:MM。
 */
function axisClock(timestampSec: number, spanSec: number): string {
  const date = new Date(timestampSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (spanSec <= 6 * 3600) return clock;
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return spanSec > 48 * 3600 ? day : `${day} ${clock}`;
}
