import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  ActivityIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  BarChart3Icon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  CpuIcon,
  FilterIcon,
  FolderIcon,
  GaugeIcon,
  InfoIcon,
  LayersIcon,
  MoonIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PanelsTopLeftIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SunIcon,
  ThermometerIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UploadIcon,
  WrenchIcon,
  XIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button as ShadcnButton } from "@/components/ui/button";
import { Card as ShadcnCard } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Toggle } from "@/components/ui/toggle";
import { cn } from "@/lib/utils";

type IconName =
  | "overview"
  | "sessions"
  | "search"
  | "close"
  | "upload"
  | "arrow"
  | "arrowUpRight"
  | "clock"
  | "shield"
  | "warning"
  | "check"
  | "checkCircle"
  | "refresh"
  | "chevron"
  | "info"
  | "filter"
  | "back"
  | "layers"
  | "gauge"
  | "power"
  | "temps"
  | "sun"
  | "moon"
  | "copy"
  | "chevronDown"
  | "sidebarCollapse"
  | "sidebarExpand"
  | "trash"
  | "folder"
  | "server"
  | "activity"
  | "sliders"
  | "wrench"
  | "sparkles"
  | "cpu";

/** shadcn ships lucide-react; the Figma icon vocabulary maps onto it. */
const ICONS: Record<IconName, LucideIcon> = {
  overview: BarChart3Icon,
  sessions: LayersIcon,
  search: SearchIcon,
  close: XIcon,
  upload: UploadIcon,
  arrow: ArrowRightIcon,
  arrowUpRight: ArrowUpRightIcon,
  clock: ClockIcon,
  shield: ShieldCheckIcon,
  warning: TriangleAlertIcon,
  check: CheckIcon,
  checkCircle: CheckCircle2Icon,
  refresh: RefreshCwIcon,
  chevron: ChevronRightIcon,
  info: InfoIcon,
  filter: FilterIcon,
  back: ArrowLeftIcon,
  layers: PanelsTopLeftIcon,
  gauge: GaugeIcon,
  power: ZapIcon,
  temps: ThermometerIcon,
  sun: SunIcon,
  moon: MoonIcon,
  copy: CopyIcon,
  chevronDown: ChevronDownIcon,
  sidebarCollapse: PanelLeftCloseIcon,
  sidebarExpand: PanelLeftOpenIcon,
  trash: Trash2Icon,
  folder: FolderIcon,
  server: ServerIcon,
  activity: ActivityIcon,
  sliders: SlidersHorizontalIcon,
  wrench: WrenchIcon,
  sparkles: LayersIcon,
  cpu: CpuIcon,
};

export function Icon({
  name,
  className = "",
}: {
  name: IconName;
  className?: string;
}) {
  const Glyph = ICONS[name];
  return (
    <Glyph
      className={cn("icon size-4.5", className)}
      size={18}
      strokeWidth={1.7}
      aria-hidden="true"
    />
  );
}

export function LedgerMark() {
  return (
    <svg
      className="ledger-mark"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3 12.2 6.8 5.2l3.8 7.6L15 5.8"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  emphasis?: "solid" | "outline" | "ghost";
  intent?: "brand" | "neutral" | "danger";
  busy?: boolean;
};

/**
 * Legacy button recipe on top of the shadcn Button (Radix Slot + CVA).
 * The `button-*` classes stay so styles.css keeps ownership of the appearance.
 */
export function Button({
  emphasis = "outline",
  intent = "neutral",
  busy = false,
  disabled,
  className = "",
  children,
  type = "button",
  ...props
}: ButtonProps) {
  const variant =
    intent === "danger"
      ? "destructive"
      : emphasis === "solid"
        ? "default"
        : emphasis === "ghost"
          ? "ghost"
          : intent === "brand"
            ? "outline"
            : "secondary";
  return (
    <ShadcnButton
      {...props}
      type={type}
      variant={variant}
      size="sm"
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn(`button button-${emphasis} button-${intent}`, className)}
    >
      <span className="button-label">{children}</span>
      {busy && <span className="button-spinner spinner" aria-hidden="true" />}
    </ShadcnButton>
  );
}

/**
 * shadcn Button for the app's "bare" controls (tree rows, session cards, rank
 * rows, inspectors). It keeps Radix Slot / CVA / data-slot semantics and the
 * accessible disabled + focus states, but opts out of the layout utilities
 * (height, gap, padding, nowrap, background) so styles.css stays authoritative
 * and no 320px overflow is introduced.
 */
export function BareButton({
  className,
  ...props
}: ComponentProps<typeof ShadcnButton>) {
  return (
    <ShadcnButton
      {...props}
      variant="ghost"
      className={cn(
        "inline-block h-auto min-h-0 w-auto shrink gap-0 whitespace-normal rounded-none bg-transparent p-0 font-normal shadow-none focus-visible:ring-0",
        className,
      )}
    />
  );
}

/**
 * shadcn Card supplies the component semantics; the neutraliser keeps legacy
 * surfaces on their own layout recipe (no forced flex column / 24px gaps).
 */
export function Panel({
  className,
  ...props
}: ComponentProps<typeof ShadcnCard>) {
  return (
    <ShadcnCard
      className={cn(
        "block gap-0 rounded-none border-0 py-0 shadow-none",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Accessible tabular data for chart surfaces. The visual chart is decorative;
 * the numbers stay readable by assistive tech and searchable.
 */
export function srTable(
  caption: string,
  headers: string[],
  rows: (string | number)[][],
) {
  // Clip via an outer box: a <table> ignores widths below its min-content size,
  // so putting `visually-hidden` on the table itself lets wide tables (e.g. the
  // 28-bucket histogram) stretch the document and cause horizontal scroll.
  return (
    <div className="visually-hidden">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * shadcn Toggle (Radix) keeps the native <button aria-pressed> contract that
 * the segmented-control UX rules require. ToggleGroup is deliberately not used:
 * Radix renders its single-select variant as radiogroup/radio instead.
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  className = "",
  title,
}: {
  label: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
  title?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(
    null,
  );

  // The sliding pill is measured from the active button so it tracks label
  // width, wrapping and font metrics without a second source of truth.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const active = container.querySelector<HTMLElement>("button.active");
      setThumb(
        active
          ? { left: active.offsetLeft, width: active.offsetWidth }
          : null,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [value, options]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (options.length < 2) return;
    const currentIndex = options.findIndex((opt) => opt.id === value);
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = currentIndex < 0 ? options.length - 1 : (currentIndex - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    }
    if (nextIndex == null || nextIndex === currentIndex) return;
    event.preventDefault();
    const nextOption = options[nextIndex];
    if (!nextOption) return;
    onChange(nextOption.id);
    requestAnimationFrame(() => {
      const buttons = containerRef.current?.querySelectorAll<HTMLButtonElement>("button");
      buttons?.[nextIndex]?.focus();
    });
  }

  return (
    <div
      ref={containerRef}
      className={`segmented-control ${className}`}
      role="group"
      aria-label={label}
      title={title}
      onKeyDown={handleKeyDown}
    >
      {thumb && (
        <span
          className="seg-thumb"
          aria-hidden="true"
          style={{
            transform: `translateX(${thumb.left}px)`,
            width: `${thumb.width}px`,
          }}
        />
      )}
      {options.map((option) => (
        <Toggle
          key={option.id}
          variant="outline"
          size="sm"
          pressed={option.id === value}
          onPressedChange={() => onChange(option.id)}
          className={option.id === value ? "active" : ""}
        >
          {option.label}
        </Toggle>
      ))}
    </div>
  );
}

export function StatePanel({
  kind,
  title,
  description,
  children,
  compact = false,
}: {
  kind: "loading" | "empty" | "error" | "missing";
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  compact?: boolean;
}) {
  return (
    <Panel
      className={`state-panel state-${kind}${compact ? " state-compact" : ""}`}
      aria-busy={kind === "loading" || undefined}
    >
      <div className="state-symbol" aria-hidden="true">
        {kind === "loading" ? (
          <span className="spinner" />
        ) : (
          <Icon name={kind === "error" ? "warning" : kind === "missing" ? "search" : "sessions"} />
        )}
      </div>
      <div role={kind === "error" ? "alert" : "status"} aria-atomic="true">
        {compact ? (
          <h3 className="state-title">{title}</h3>
        ) : (
          <h2 className="state-title" tabIndex={-1}>
            {title}
          </h2>
        )}
        {description && <p className="state-description">{description}</p>}
      </div>
      {children && <div className="state-actions">{children}</div>}
    </Panel>
  );
}

/** shadcn Alert, with the notice's own live-region role kept on `.notice-copy`. */
export function Notice({
  tone = "info",
  children,
  action,
}: {
  tone?: "info" | "warning" | "error" | "success";
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Alert
      variant={tone === "error" ? "destructive" : "default"}
      role={undefined}
      className={`notice notice-${tone}`}
    >
      <Icon
        name={
          tone === "success" ? "check" : tone === "info" ? "info" : "warning"
        }
      />
      <div
        className="notice-copy"
        role={tone === "error" ? "alert" : "status"}
        aria-atomic="true"
      >
        {children}
      </div>
      {action && <div className="notice-action">{action}</div>}
    </Alert>
  );
}

export function SearchField({
  id,
  value,
  onChange,
  onSubmit,
}: {
  id: string;
  value: string;
  onChange: (query: string) => void;
  onSubmit?: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const composing = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!composing.current) setDraft(value);
  }, [value]);

  function clear() {
    composing.current = false;
    setDraft("");
    onChange("");
    inputRef.current?.focus();
  }

  return (
    <form
      className="search-field"
      role="search"
      aria-label="会话搜索"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (composing.current) return;
        onChange(draft);
        onSubmit?.();
        inputRef.current?.blur();
      }}
    >
      <Label className="visually-hidden" htmlFor={id}>
        筛选会话
      </Label>
      <Icon name="search" />
      <Input
        ref={inputRef}
        id={id}
        className="session-search"
        type="search"
        value={draft}
        autoComplete="off"
        spellCheck={false}
        placeholder="搜索会话、目录或模型"
        aria-keyshortcuts="/ Control+k Meta+k"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          onChange(event.currentTarget.value);
        }}
        onChange={(event) => {
          setDraft(event.target.value);
          if (!composing.current) onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (composing.current || event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            if (draft) clear();
            else inputRef.current?.blur();
          }
        }}
      />
      {draft ? (
        <Button
          emphasis="ghost"
          className="search-clear"
          aria-label="清除会话搜索"
          onClick={clear}
        >
          <Icon name="close" />
        </Button>
      ) : !focused ? (
        <kbd className="search-kbd" aria-hidden="true">/</kbd>
      ) : null}
    </form>
  );
}
