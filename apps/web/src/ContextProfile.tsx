import type { ContextBucket, ContextProfile as Profile } from "./api";
import { formatCompactTokens } from "./format";
import { BareButton, Panel } from "./ui";

export type ContextBucketId = "tools" | "skills";

const LABELS: Record<ContextBucketId, string> = {
  tools: "工具",
  skills: "技能",
};

const EMPTY: Record<ContextBucketId, string> = {
  tools: "该会话未记录工具 schema。Codex 核心工具（exec 等）通常不写入 JSONL。",
  skills: "该会话未记录技能目录。",
};

type Props = {
  profile: Profile;
  open: ContextBucketId | null;
  onOpen: (id: ContextBucketId | null) => void;
};

function BucketPanel({
  id,
  bucket,
  open,
  onToggle,
}: {
  id: ContextBucketId;
  bucket: ContextBucket;
  open: boolean;
  onToggle: () => void;
}) {
  const sortedItems = [...bucket.items].sort((a, b) => b.chars - a.chars);
  const maxItemChars = sortedItems[0]?.chars ?? 0;
  const bucketTotal = bucket.chars > 0
    ? bucket.chars
    : sortedItems.reduce((sum, item) => sum + item.chars, 0);
  return (
    <div className={`context-bucket ${open ? "open" : ""}`}>
      <BareButton
        type="button"
        className="context-bucket-head"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="context-bucket-label">{LABELS[id]}</span>
        <span className="context-bucket-size">
          {bucket.items.length} 项 · {formatCompactTokens(bucket.chars)} 字符
        </span>
      </BareButton>
      {open &&
        (sortedItems.length === 0 ? (
          <p className="context-empty">{EMPTY[id]}</p>
        ) : (
          <ul className="context-items">
            {sortedItems.map((item) => {
              const pct =
                maxItemChars > 0
                  ? Math.max(3, (100 * item.chars) / maxItemChars)
                  : 0;
              const share =
                bucketTotal > 0 ? Math.round((100 * item.chars) / bucketTotal) : 0;
              return (
                <li key={`${id}-${item.name}-${item.source ?? ""}`}>
                  <div className="context-item-top">
                    <span className="context-item-name">{item.name}</span>
                    <span className="context-item-chars">
                      {item.chars.toLocaleString("en-US")}
                      {bucketTotal > 0 ? ` · ${share}%` : ""}
                    </span>
                  </div>
                  <div className="context-item-bar" aria-hidden="true">
                    <span style={{ width: `${pct.toFixed(1)}%` }} />
                  </div>
                  {item.source && (
                    <div className="context-item-source">{item.source}</div>
                  )}
                  {item.description && (
                    <div className="context-item-desc">{item.description}</div>
                  )}
                </li>
              );
            })}
          </ul>
        ))}
    </div>
  );
}

export function ContextProfileCard({ profile, open, onOpen }: Props) {
  function toggle(id: ContextBucketId) {
    onOpen(open === id ? null : id);
  }

  const toolsChars = profile.tools.chars ?? 0;
  const skillsChars = profile.skills.chars ?? 0;
  const totalChars = toolsChars + skillsChars;
  const toolsPct = totalChars > 0 ? (100 * toolsChars) / totalChars : 0;
  const skillsPct = totalChars > 0 ? (100 * skillsChars) / totalChars : 0;

  return (
    <Panel role="region" className="chart-card context-card" data-testid="context-card">
      <div className="context-card-head">
        <h3>工具与技能上下文</h3>
        <span className="context-card-total mono">{formatCompactTokens(totalChars)} chars</span>
      </div>
      {totalChars > 0 && (
        <div className="context-ratio-bar" aria-hidden="true">
          {toolsChars > 0 && (
            <span
              className="context-ratio-tools"
              style={{ width: `${toolsPct.toFixed(1)}%` }}
              title={`工具 ${toolsPct.toFixed(0)}%`}
            />
          )}
          {skillsChars > 0 && (
            <span
              className="context-ratio-skills"
              style={{ width: `${skillsPct.toFixed(1)}%` }}
              title={`技能 ${skillsPct.toFixed(0)}%`}
            />
          )}
        </div>
      )}
      <p className="chart-desc">
        展开查看注入上下文的条目明细。长度为字符数，非账单 token。
      </p>
      <div className="context-buckets">
        <BucketPanel
          id="tools"
          bucket={profile.tools}
          open={open === "tools"}
          onToggle={() => toggle("tools")}
        />
        <BucketPanel
          id="skills"
          bucket={profile.skills}
          open={open === "skills"}
          onToggle={() => toggle("skills")}
        />
      </div>
    </Panel>
  );
}
