import { memo, useEffect, useState } from "react";
import type { TreeNode } from "./api";
import { treeAppearance } from "./buckets";
import { useUnit } from "./UnitContext";
import {
  allocatePercents,
  formatCostTokens,
  formatCost,
  formatCostTitle,
} from "./format";
import { BareButton, Panel } from "./ui";

export function siblingDisplayPercents(
  children: Array<{ cost: { raw: number } }>,
): number[] {
  return allocatePercents(children.map((child) => child.cost.raw));
}

type Props = {
  tree: TreeNode;
  selectedNodeId: string | null;
  onSelect: (id: string) => void;
};

function TreeRow({
  node,
  prefix,
  isLast,
  depth,
  selectedNodeId,
  displayPercent,
  showEmpty,
  open,
  isOpen,
  onToggle,
  onSelect,
}: {
  node: TreeNode;
  prefix: string;
  isLast: boolean;
  depth: number;
  selectedNodeId: string | null;
  displayPercent: number;
  showEmpty: boolean;
  open: boolean;
  isOpen: (id: string) => boolean;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const { unit } = useUnit();
  const branch = depth === 0 ? "" : isLast ? "└─" : "├─";
  const isRootChild = depth === 1;
  const appearance = treeAppearance(node.label, node.kind, node.bucket);
  const muted = node.cost.raw === 0 && !node.cost.unmeasured && depth > 0;
  const selected =
    selectedNodeId === node.id || (selectedNodeId == null && depth === 0);
  const children = node.children.filter(
    (child) =>
      showEmpty ||
      child.cost.raw !== 0 ||
      !!child.cost.unmeasured ||
      child.turnIds.length > 0 ||
      (selectedNodeId != null && findNodeById(child, selectedNodeId) != null),
  );
  const childPercents = siblingDisplayPercents(children);

  const hasChildren = children.length > 0;
  return (
    <>
      <div className="tree-line">
      {hasChildren ? (
        <button
          type="button"
          className="tree-toggle"
          aria-expanded={open}
          aria-label={`${open ? "折叠" : "展开"} ${appearance.label}`}
          onClick={() => onToggle(node.id)}
        >
          {open ? "▾" : "▸"}
        </button>
      ) : (
        <span className="tree-toggle-spacer" aria-hidden="true" />
      )}
      <BareButton
        type="button"
        className={`tree-row${selected ? " selected" : ""}${muted ? " muted" : ""}`}
        aria-pressed={selected}
        onClick={() => onSelect(node.id)}
        onDoubleClick={() => {
          if (hasChildren) onToggle(node.id);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") {
            if (hasChildren && !open) {
              e.preventDefault();
              onToggle(node.id);
              return;
            }
            if (hasChildren && open) {
              const rows = Array.from(
                e.currentTarget.closest(".cost-tree-rows")?.querySelectorAll<HTMLButtonElement>(".tree-row") ?? [],
              );
              const idx = rows.indexOf(e.currentTarget);
              if (idx >= 0 && rows[idx + 1]) {
                e.preventDefault();
                rows[idx + 1]?.focus();
              }
            }
            return;
          }
          if (e.key === "ArrowLeft" && hasChildren && open) {
            e.preventDefault();
            onToggle(node.id);
            return;
          }
          if (
            e.key !== "ArrowDown" &&
            e.key !== "ArrowUp" &&
            e.key !== "Home" &&
            e.key !== "End"
          ) {
            return;
          }
          const rows = Array.from(
            e.currentTarget.closest(".cost-tree-rows")?.querySelectorAll<HTMLButtonElement>(".tree-row") ?? [],
          );
          if (rows.length === 0) return;
          e.preventDefault();
          const idx = rows.indexOf(e.currentTarget);
          const nextIdx =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? rows.length - 1
                : e.key === "ArrowDown"
                  ? Math.min(rows.length - 1, idx + 1)
                  : Math.max(0, idx - 1);
          rows[nextIdx]?.focus();
        }}
      >
        <span className="tree-prefix">
          {prefix}
          {branch}
        </span>
        <span
          className="tree-swatch"
          style={{ background: appearance.color }}
        />
        <span className="tree-label" title={appearance.label}>
          {appearance.label}
        </span>
        <span className="tree-bar" aria-hidden="true">
          <span
            className="tree-bar-fill"
            style={{
              width: `${Math.min(100, Math.max(0, displayPercent))}%`,
              background: appearance.color,
            }}
          />
        </span>
        <span
          className="tree-percent"
          {...(isRootChild ? { "data-percent": true } : {})}
        >
          {displayPercent.toFixed(1)}%
        </span>
        <span className="tree-cost" title={formatCostTitle(node.cost, unit)}>
          {unit === "tokens"
            ? formatCostTokens(node.cost)
            : formatCost(node.cost, unit)}
        </span>
      </BareButton>
      </div>
      {open && children.map((child, i) => (
        <TreeRow
          key={child.id}
          node={child}
          prefix={depth === 0 ? "" : prefix + (isLast ? "  " : "│ ")}
          isLast={i === children.length - 1}
          depth={depth + 1}
          selectedNodeId={selectedNodeId}
          displayPercent={childPercents[i] ?? 0}
          showEmpty={showEmpty}
          open={isOpen(child.id)}
          isOpen={isOpen}
          onToggle={onToggle}
          onSelect={onSelect}
        />
      ))}
    </>
  );
}

function ancestorIds(root: TreeNode, id: string): string[] {
  const path: string[] = [];
  function walk(node: TreeNode): boolean {
    if (node.id === id) return true;
    for (const child of node.children) {
      if (walk(child)) {
        path.push(node.id);
        return true;
      }
    }
    return false;
  }
  walk(root);
  return path;
}

export const CostTree = memo(CostTreeView);

function CostTreeView({ tree, selectedNodeId, onSelect }: Props) {
  const [showEmpty, setShowEmpty] = useState(false);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(
    () => new Set([tree.id]),
  );

  useEffect(() => {
    if (!selectedNodeId) return;
    const ancestors = ancestorIds(tree, selectedNodeId);
    if (ancestors.length === 0) return;
    setOpenIds((current) => {
      if (ancestors.every((id) => current.has(id))) return current;
      const next = new Set(current);
      for (const id of ancestors) next.add(id);
      return next;
    });
  }, [selectedNodeId, tree]);

  function toggle(id: string) {
    setOpenIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function countEmptyBranches(node: TreeNode): number {
    let count = 0;
    for (const child of node.children) {
      if (child.cost.raw === 0 && !child.cost.unmeasured) count += 1;
      count += countEmptyBranches(child);
    }
    return count;
  }

  const emptyBranchCount = countEmptyBranches(tree);
  const expandableIds: string[] = [];
  (function collect(node: TreeNode) {
    if (node.children.length > 0) {
      expandableIds.push(node.id);
      for (const child of node.children) collect(child);
    }
  })(tree);
  const allExpanded = expandableIds.every((id) => openIds.has(id));

  return (
    <Panel className="cost-tree chart-card">
      <div className="cost-tree-head">
        <h3>费用树</h3>
        {expandableIds.length > 1 ? (
          <div className="cost-tree-actions">
            <button
              type="button"
              className="cost-tree-action-btn"
              onClick={() => setOpenIds(allExpanded ? new Set([tree.id]) : new Set(expandableIds))}
            >
              {allExpanded ? "全部折叠" : "全部展开"}
            </button>
          </div>
        ) : (
          <span className="cost-tree-pill">按行为归类</span>
        )}
      </div>
      <div className="cost-tree-rows">
        <TreeRow
          node={tree}
          prefix=""
          isLast
          depth={0}
          selectedNodeId={selectedNodeId}
          displayPercent={100}
          showEmpty={showEmpty}
          open={openIds.has(tree.id)}
          isOpen={(id) => openIds.has(id)}
          onToggle={toggle}
          onSelect={onSelect}
        />
      </div>
      {emptyBranchCount > 0 && (
        <div className="cost-tree-foot">
          <span className="cost-tree-empty-note">
            {showEmpty ? `已展开全部 ${emptyBranchCount} 项零用量分类` : `已隐藏 ${emptyBranchCount} 项零用量分类`}
          </span>
          <BareButton
            type="button"
            className="secondary-action tree-empty-toggle"
            aria-pressed={showEmpty}
            aria-label={showEmpty ? "隐藏零用量分类" : "显示零用量分类"}
            onClick={() => setShowEmpty((current) => !current)}
          >
            {showEmpty ? "隐藏空项" : "显示空项"}
          </BareButton>
        </div>
      )}
    </Panel>
  );
}

export function findNodeById(root: TreeNode, id: string): TreeNode | null {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findNodeById(child, id);
    if (found) return found;
  }
  return null;
}

export function resolveSelectedNode(
  root: TreeNode,
  id: string | null,
): TreeNode {
  if (!id) return root;
  return findNodeById(root, id) ?? root;
}

export function findNodeForTurnId(
  root: TreeNode,
  turnId: string,
): TreeNode | null {
  for (const child of root.children) {
    const found = findNodeForTurnId(child, turnId);
    if (found) return found;
  }
  if (root.turnIds.includes(turnId)) return root;
  return null;
}

export function suggestionTarget(
  tree: TreeNode,
  turnIds: string[],
): { turnId: string; nodeId: string } | null {
  const turnId = turnIds[0];
  if (!turnId) return null;
  const node = findNodeForTurnId(tree, turnId);
  return { turnId, nodeId: node?.id ?? tree.id };
}

export function collectTurnIds(node: TreeNode): Set<string> {
  const ids = new Set<string>();
  function walk(n: TreeNode) {
    for (const id of n.turnIds) ids.add(id);
    for (const child of n.children) walk(child);
  }
  walk(node);
  return ids;
}
