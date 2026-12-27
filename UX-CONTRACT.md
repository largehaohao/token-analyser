# UX contract

## Product context

Token Analyser is a local usage ledger for Codex users. It follows the existing Simplified Chinese interface (`zh-CN`), Gregorian dates, and the browser's IANA timezone. Technical model/tool names and Tokens, Credits, USD, and Fast remain unchanged. Accessibility target: WCAG 2.2 AA. Visual identity and token ownership are in [DESIGN.md](DESIGN.md).

## Business-context sources

| Domain                         | Maintained source                                                                        | UI consequence                                                                  | Reviewed   |
| ------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------- |
| Local access and privacy       | `docs/superpowers/specs/2026-08-27-agent-token-monitor-design.md`, Decisions / Non-goals | No account, telemetry, cloud hosting, or remote font requests                   | 2026-08-31 |
| Import lifecycle and retention | `README.md`, `packages/engine/src/server.ts`                                             | Local imports persist; existing files are not overwritten; a list row can be removed after confirmation, agent logs are never deleted         | 2026-08-31 |
| Usage and estimates            | `README.md`, product brief, existing `format.ts`, `config/api-prices.json`              | Retain dated estimate disclaimer; unknown prices remain `—`; priced IDs stay explicit, aliases declared in config | 2026-10-19 |
| Waste updates                  | Product brief, `PATCH /sessions/:id/waste-toggles`                                       | Only analysis preferences change; same turn counts once                         | 2026-08-31 |
| Existing navigation and locale | `App.tsx`, `session-navigation.ts`, `index.html`                                         | Overview, session selector/detail, Chinese copy, local state                    | 2026-08-31 |

The older brief's classification list is refined by the maintained README and current engine. This UI work preserves that newer classification and does not change financial or domain rules. There are no payment, permission-management, legal-consent, or destructive workflows to invent.

## Canonical UI Map

| Capability      | Canonical owner                                                      | Source of truth                 | Allowed variants                                     | Verification                                           |
| --------------- | -------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| Form            | `ui.tsx:SearchField`, `App.tsx`, `SessionList.tsx`, `import-file.ts` | This contract; import API       | Local search / single-file import                    | Browser IME, clear, validation, duplicate-submit tests |
| Scrollbar       | `apps/web/src/styles.css`                                            | DESIGN.md                       | Document / bounded table / session selector geometry | Computed style and responsive browser tests            |
| Feedback        | `ui.tsx:Notice`, `ui.tsx:StatePanel`                                 | This contract                   | Loading / empty / missing / error / stale / success  | Live regions and request failure tests                 |
| Navigation      | `App.tsx`, `session-navigation.ts`                                   | This contract                   | Overview / sessions                                  | Back, reload, filter restoration                       |
| Choice controls | `ui.tsx:SegmentedControl`                                            | This contract                   | Time range / display unit                            | Pressed state and keyboard tests                       |
| Read/detail     | `CostTree.tsx`, `TurnTable.tsx`, `DetailSection.tsx`                 | Product brief and this contract | Session / category / turn evidence                   | Disclosure, paging, keyboard tests                     |
| Analysis update | `WasteToggles.tsx`                                                   | Waste PATCH API                 | Serialized preference updates                        | Success, rollback, recovery tests                      |
| Analysis surface | `LedgerHero.tsx`, `LedgerStrip.tsx`, `TrendPanel.tsx`, `OverviewPanels.tsx`, `Histogram.tsx`, `visual-metrics.ts`, `perf-buckets.ts`, `session-range.ts` | Engine overview payload; this contract | Hero total, comparison and sparkline / secondary figures / daily trend and windowed session ranking / donut composition / behaviour ranking / histograms | Fixed-bucket tests, comparison-window tests, `visual-metrics` unit tests, chart `srTable`, keyboard tooltip tests |
| Performance     | `PerformanceMetrics.tsx`, `ContextMeter.tsx`, `performance.ts`        | This contract; session API      | Agent-task basis / per-request basis / not recorded  | Basis label, unavailable-reason, context-meter tests   |

No custom select/listbox or date-picker popup, bulk table selection, toast, or authentication is present. Two native modal dialogs exist: the shortcut list, and the confirmation for removing one session from the ledger. Removal keeps the agent’s original logs, says so, cannot be dismissed while the request is in flight, and returns focus to the row’s ⋯ button. The row menu is a real `menu`: arrow keys, Home/End and Escape stay inside it, it is clamped to the viewport, and closing it returns focus to its trigger. The hardware electricity preview uses native datetime-local inputs. Segmented buttons are not listboxes; disclosure and inline feedback do not need a modal or toast system.

## Measurement basis

- The performance panel names its unit: `统计口径：整次 agent 任务` when the
  summary uses Codex agent-task windows, `统计口径：单次模型请求` when it uses
  per-request timing. Request-level and task-level samples are never mixed, and
  the tok/s heading follows the basis (`任务平均 tok/s` / `请求平均 tok/s`).
- Timing is only ever read from recorded fields for TTFT, tok/s, and 模型请求总时间.
  Gaps between log timestamps are never presented as those figures. 任务完成总时间
  is a separate clock: completed agent-task windows when they exist, otherwise the
  request-only session span (first request start → last request end, else
  startedAt→lastEventAt). It is never mixed with the tok/s decode window.
- Timing a source does not log is added at the source, never reconstructed here:
  pi's `request_timing` entries are measured inside the provider request by
  `integrations/pi/request-timing.ts`, so they enter the request-basis summary
  like any recorded field, and sessions without them keep
  `日志未记录首 token 时间` and name the extension that records it.
- The tok/s denominator is stated per sample. A request that recorded TTFT
  divides its output by the decode window and is labelled
  `解码时长（请求时长 − 首 token 等待）`; a request that logged only a duration
  divides by the whole window and is labelled `请求总耗时（含首 token 等待）`; a
  source-recorded speed says `采用日志记录的本次请求输出速度`. The two
  denominators are never presented as one measurement. The duration card lists
  two clocks: `模型请求总时间` (sum of each request's full duration) and
  `任务完成总时间` (task windows, or the request-only session span).
- A missing measurement keeps its `—` value and states why
  (`日志未记录首 token 时间`, `该来源未记录请求时长或输出 Token 数`).
  `0.00` is shown only for a recorded zero. A recorded first-token time that
  exceeds the logged request window stays visible, and that request's tok/s is
  `—` because no decode window can be derived from the two numbers.
- Cursor's context meter renders in **上下文与会话信息** as a context size with
  its category breakdown, labelled as a source-recorded measurement. It never
  enters token totals, cost, cache-hit rates, or the performance panel.

## Analysis surfaces

- The ledger strip answers the five questions a cost review starts with: total
  spend, its money companion when the unit is tokens, sessions and request turns,
  cache hit, unpriced usage, and suspected waste. The money figure appears beside
  the token figure; it is never a duplicate of the token number.
  USD-only sources keep their USD companion when credits are unavailable. Cache
  hit is displayed as a percentage of input. Unpriced usage is already part of
  input/output totals and appears as an overlapping note, not a third component.
- A figure carries a comparison only when an equal-length previous window exists.
  `session-range.ts:previousWindow` derives it from the same range definition; for
  `全部` there is no previous window, so no comparison is shown and none is
  invented. A rolling window compares against the window that ended at its start.
  Changing source or range clears the previous comparison until its matching
  request succeeds; both windows derive their boundary from one request time.
- Latency buckets are fixed and shared: the engine's `TTFT_EDGES_MS` and
  `TPS_EDGES` and the UI's `TTFT_EDGES_S` / `TPS_EDGES` describe one scale, and the
  overview aggregate and per-session turn histograms render with the same labels.
  Bucket upper edges are inclusive, and explicitly recorded request speeds remain
  eligible even when duration is unavailable. Overview coverage includes all
  samples in scope, including those without measurements.
  Turns without a recorded measurement stay out of the buckets and inside the
  stated denominator; a histogram with no samples says so instead of drawing axes.
- Each attributed behaviour row opens `查看会话` with the same source and
  observation window. A dismissible filter names the category. The engine matches
  the rounds that actually contributed to that category, including descendant sessions.
- The session ranking uses costs from the selected window and sorts on the current
  display unit. The page refreshes rolling windows on a clock tick and on return
  to the visible tab. Missing measurements retain their lower-bound or unknown
  labels across the total and charts. A comparison with incomplete usage shows
  an unavailable state.
- Chart surfaces are never the only reading: trend, composition, ranking,
  models and histograms publish the same numbers as a screen-reader table, and the
  trend column exposes a focusable tooltip dismissed by `Escape`.
- Trend columns, heat-calendar cells and the hero sparkline connect a total to its
  evidence: their tooltip carries an explicit `查看当日会话` action that hands the
  question to the session list filtered to sessions active on that local day
  (range resets to `全部`, a dismissible day chip names the filter, and no filter is
  applied silently). Hover/focus/first-touch still opens the read-only tooltip first;
  `Escape` dismisses it. Heat-calendar cells are focusable buttons with the same
  tooltip and a keyboard `Enter` drill-down; empty weekday slots stay inert.
- The composition donut is interactive without becoming a filter: hovering or
  focusing a segment (or its legend row) emphasises that segment, dims the others
  and swaps the centre readout to the segment's exact value and share; clicking or
  pressing `Enter`/`Space` locks that readout until toggled off. The donut always
  remains the unfiltered token partition, and the legend rows are pressed buttons
  mirroring the segments.
- The hero sparkline scrubs: pointer movement or `ArrowLeft`/`ArrowRight`/`Home`/`End`
  moves a crosshair and a per-day readout (with the equal-length previous window drawn
  as a dashed ghost on the same scale). `Enter` opens the selected day. The
  tooltip action also accepts focus via Tab. Escape closes it and restores focus. A window with no recorded
  usage states that plainly instead of drawing a zero axis, in both the hero and the
  trend panel.
- Trend annotations are redundant encodings of recorded data, not new data: a
  dashed window-average line (labelled with its value, drawn only with ≥2 known
  days), a dot and bold tick on today's column, weekend column shading, and
  nice-number Y ticks. Hovering or focusing a column dims the others and shows a
  crosshair; the tooltip and `srTable` values are unchanged.
- Histograms mark the p50 and p95 buckets with dashed labelled marks derived
  from the same fixed counts, name both buckets in the chart's accessible
  label, and offer a `累积` (CDF) toggle per histogram. The toggle is a pressed
  button, changes only the view of the same samples, and keeps the bucket
  scale, denominator and summary line intact.
- The orange trend segment identifies ledger/parse anomalies (`flaggedCost`),
  independently of waste rules. Dates align below bars, and the first touch opens
  a tooltip kept within the viewport. Model tables scroll inside their disclosure
  down to 320px and retain missing-usage notes and lower-bound token values.
- Session rows carry a thin cached/uncached/output composition micro-bar drawn from
  the same `--chart-*` tokens as the donut, so each row shows its token shape at a
  glance; it is a reading, not a control, and doesn't replace the waste bar.
- The overview quota is the latest quota event captured inside its window. Its
  capture time is retained in snapshots/cache and never replaced by session activity.

## Dataset navigation

- The API returns the complete session summary list. Preserve the existing explicit Load more strategy: 100 sessions or 100 turns per batch. Do not infer server paging or an incomplete dataset.
- Session queries filter locally, commit after IME composition, and clear immediately. Empty input is distinct from no results. A clear action returns focus to the search input.
- **Privacy override to URL defaults:** session IDs, search queries (which can contain local paths), list limit, and scroll position stay in tab-scoped sessionStorage. They never enter URLs or persistent localStorage. Range and active view are restored per tab; only `#overview`, `#sessions`, and `#power` appear in route URLs. Display unit and light/dark theme are the only persistent local preferences; both are non-sensitive (`token-analyser:unit`, `token-analyser:theme`), and the theme falls back to `prefers-color-scheme` when unset.
- Browser Back restores the route, selection, and range. Returning to sessions restores its query, batch limit, and scroll offset. Changing a query resets the batch; a selected session outside the query remains readable and is explicitly explained.
- Below 780px, the filter toolbar starts collapsed with the current source, range and unit visible in its summary. The filter button exposes its expanded state and controls relationship.
- Below 780px, list and detail are separate panes: selecting a session opens and focuses detail; returning restores the selected list item. The search shortcut reveals the list first. A selected item outside the search results remains accessible through “查看当前会话”. This presentation state stays local to the current mount.
- Filters and new data cannot strand a batch beyond the dataset. Current visible/total count remains available. There are no sort or bulk-selection controls.

## Flow ledger

| Operation                | Pending                                                          | Success and focus                                                                                                                                   | Failure recovery                                                                                | Source                 |
| ------------------------ | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------- |
| Open overview / sessions | Keep header; reserved loading panel for missing data             | Route title updates; page heading receives focus on route change                                                                                    | Retry in affected panel; navigation remains usable                                              | Existing routes        |
| Select session           | Keep list usable; never show the previous session as the new one | Load exact selection; keep focus on selection control                                                                                               | Distinguish 404 from request error; retry; keep same-session stale data                         | Session GET API        |
| Filter sessions          | Local; composition does not filter prematurely                   | Announce count; focus remains in input                                                                                                              | No results offers clear; full selected detail remains available                                 | Existing full-list API |
| Import JSONL / NDJSON    | App-owned single-flight guard; file name; fixed-size busy action | Server acknowledgement clears search and announces success; open detail with all time if still in sessions, otherwise offer an explicit open action | Retain file/error; never automatically resend uncertain POST; inspect session list before retry | Import API             |
| Change waste rule        | Block repeated activation during save; show saving state         | Only server-confirmed snapshot changes amounts; remain in context                                                                                   | Restore/reconcile authoritative state, retain error, offer retry                                | Waste PATCH API        |
| Update model prices      | Disabled button plus loading copy naming every price source      | Success names each source's synced counts and its date, then local totals recompute                                                                  | A source that cannot be reached keeps its local rates and is named in the notice; retry stays available                                                     | Pricing POST API       |
| Open turn evidence       | Immediate native button disclosure                               | `aria-expanded`; complete prompt, input and recorded output are reachable                                                                           | Empty tools have explicit copy                                                                  | Product brief          |

## Navigation and responsive behavior

Top-level navigation uses real hash links with `aria-current`. Route, tab and theme changes animate through the View Transitions API where the browser supports it and reduced motion is off; otherwise the swap is immediate, so navigation never depends on the animation. The palette is applied inside the theme transition callback, and a one-shot colour ease never changes layout. Route document title policy: `成本总览 · Token Analyser`, `会话明细 · Token Analyser`, `硬件温度 · Token Analyser`, or `硬件用电 · Token Analyser`; failures use an honest route label and never leak prompts or local paths into the title. Session selection is a button action inside the current route. A skip link targets the current main region.

The document scrolls naturally. On desktop the session selector can scroll independently; on narrow screens it remains a bounded region above the detail. The turn table scrolls horizontally with an explicit cue and vertically within its own frame. Full evidence remains reachable at 360px and reduced motion. The narrow header is not sticky, so it cannot cover the focused field or evidence.

Long model names and session IDs wrap where needed; row previews may truncate because explicit details expose the complete value. Turn timestamps retain exact date/time access. The top-level route change focuses its heading; selecting a session keeps list focus. Ctrl/Command+K focuses session search without intercepting IME or typing. Single-character shortcuts (listed under `?`) ignore typing, IME, modifier keys, an open row menu and any open dialog; `?` alone also closes its own dialog. A copy action announces success only after the clipboard accepted the text.

## Feedback and async resilience

One inline Notice/StatePanel family owns errors, pending, empty, and success copy. Critical failures persist until recovery or an explicit dismissal; no success toast masks an error. Global connection status describes the SSE connection. A disconnected stream keeps readable data and revalidates on reconnect; HTTP failures, not browser online hints, determine read availability.

Existing request sequencing and coalescing remain canonical. Only the current selection/range may commit results or clear its pending state. Reads have a bounded timeout and an explicit retry. Background failure preserves usable data and explains staleness. Cross-session or out-of-range stale data is never presented under a new heading.

Import is non-idempotent file creation: prevent duplicate submission, never auto-retry, and explain uncertain completion rather than promising cancellation. The app shell owns the guard from file reading through server acknowledgement; changing views preserves progress and cannot start a second import. Completion while browsing overview stays on overview and offers an action to open the imported detail. A successful import must not be reported as failed merely because a follow-up read failed; invalidate any list read started before the write. The server's 256 MiB limit is mirrored for early validation and remains authoritative. Import state is kept only in memory; reloading during upload may leave completion uncertain, so inspect the session list before resending.

Waste toggles are local analysis preferences, not money transfers. Changes use the existing serialized PATCH path. A failed save remains a visible failure even if a subsequent GET successfully restores the server value. No offline write queue, durable secret draft, multi-user merge, or unsupported cancellation is promised.

## Validation and safety

Product forms use `noValidate`. Search has a real label, clear action, and composition guards. Import validates extension, non-empty contents, size, and one-file scope before upload, preserves the filename, and associates textual errors with the file action. The picker remains a keyboard alternative to drag-and-drop. A hidden native input is not a second invisible tab stop.

There are no unsaved text-edit forms, sensitive-value fields, clipboard operations, or destructive actions. Evidence is rendered as React text, never HTML. File content and prompts are not persisted in browser storage. No new retention or consent policy is introduced.

## Verification

Required checks: web TypeScript, engine and web unit tests, production build, Playwright against isolated fixture ports, token drift check, and DESIGN.md lint. The Frontend Design Premium strict audit is run by the auditor against this contract.

Compare overview and session detail in both light and dark themes (header toggle, persisted preference, and `prefers-color-scheme` fallback) at desktop and 390px. Exercise normal, loading (reserved geometry placeholders), zero data, no matches, read failure/retry, stale requests, import validation/single-flight/success/failure, toggle failure, keyboard, Back/reload, long text, reduced motion (count-ups, flashes, bar growth, curve morphs and view transitions must all land immediately; computed `animation-duration` / `transition-duration` on data surfaces must be `0s`), and global scrollbar styles. No Japanese market, dropdown popup, auth, or payment verification is applicable.

## Hardware electricity preview

`HardwarePowerPage.tsx` owns `#power`; `hardware-power.ts` owns the power data adapter,
range validation, trapezoidal energy integration and CNY cost. The engine queries a
configured local Prometheus API; on failure the API reports `connected: false` and the
adapter supplies deterministic demo samples, which the page labels as demo. Electricity
never enters Token cost totals. CPU and GPU are components of the whole-machine
reading, not additional totals. Range controls update trends, energy and cost;
current watts remain current. Custom ranges are limited to 31 days. Missing
samples interrupt integration, incomplete energy/cost is labelled as a lower
bound, and measured zero remains distinct from missing. The price field starts
at 0.6629 CNY/kWh, is editable, and is echoed at full precision (0.6629, not
0.66) beside the cost; whole-machine energy and cost are the page's primary
readings and repeat as a summary under the page title. Sampling adapts to the
range (15 s, 1 min, 10 min, 30 min, capped at ~2 000 samples per request) and
the visible curve only aggregates those samples into per-bucket means; energy,
average and peak stay on the raw grid. The status line, chart description,
tooltip and screen-reader table name the sampling grid, the bucket width, the
bucket window and the sample count, so an averaged curve is never presented as
raw readings, and sub-minute buckets show seconds in their labels. Native date inputs and
price errors are labelled; charts have a screen-reader table and focusable data
points; the statistics table has a keyboard-accessible horizontal scroll region.
The current-power gauge is decorative (`aria-hidden`) beside the exact watt
figure and states its scale; its arc and peak mark derive from the same current
sample and interval peak as the statistics. Curve morphs and the temperature
canvas interpolation only ease between recorded grids — a changed sample-gap
pattern snaps, so animation never invents a reading.
