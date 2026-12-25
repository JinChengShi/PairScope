import { useCallback, useEffect, useReducer, useRef } from "react";
import { ChevronsUpDown } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { getDiffPage } from "../lib/backend";
import type { CompareSummary, DiffRow } from "../lib/types";

const ROW_H = 24;
const PAGE_SIZE = 500;

type CellBg = "same" | "added" | "deleted" | "modified" | "empty";

function sideStyles(kind: DiffRow["kind"]): {
  leftBg: CellBg;
  rightBg: CellBg;
  leftMark: string;
  rightMark: string;
} {
  switch (kind) {
    case "added":
      return { leftBg: "empty", rightBg: "added", leftMark: "", rightMark: "+" };
    case "deleted":
      return { leftBg: "deleted", rightBg: "empty", leftMark: "−", rightMark: "" };
    case "modified":
      return { leftBg: "modified", rightBg: "modified", leftMark: "~", rightMark: "~" };
    default:
      return { leftBg: "same", rightBg: "same", leftMark: "", rightMark: "" };
  }
}

function barClass(bg: CellBg): string {
  return bg === "added" || bg === "deleted" || bg === "modified" ? `dg-bar-${bg}` : "";
}

/** 修改行内的字符级差异高亮：去掉公共前后缀，只标记真正变化的中段。 */
function renderInline(text: string, other: string) {
  const a = Array.from(text);
  const b = Array.from(other);
  let prefix = 0;
  const maxPrefix = Math.min(a.length, b.length);
  while (prefix < maxPrefix && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const mid = a.slice(prefix, a.length - suffix).join("");
  if (!mid) return text;
  return (
    <>
      {a.slice(0, prefix).join("")}
      <mark className="dg-inline">{mid}</mark>
      {a.slice(a.length - suffix).join("")}
    </>
  );
}

export function DiffGrid({
  summary,
  currentHunk,
  onToggleFold,
}: {
  summary: CompareSummary;
  currentHunk: number;
  onToggleFold: (foldId: number, expanded: boolean) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<Map<number, DiffRow[]>>(new Map());
  const loadingRef = useRef<Set<number>>(new Set());
  const failedRef = useRef<Set<number>>(new Set());
  const [, force] = useReducer((x: number) => x + 1, 0);

  const virtualizer = useVirtualizer({
    count: summary.totalRows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 16,
  });
  const items = virtualizer.getVirtualItems();

  const ensureRange = useCallback(
    (startIndex: number, endIndex: number) => {
      const total = summary.totalRows;
      if (total <= 0) return;
      const firstPage = Math.floor(Math.max(0, startIndex) / PAGE_SIZE);
      const lastPage = Math.floor(Math.min(total - 1, endIndex) / PAGE_SIZE);
      for (let p = firstPage; p <= lastPage; p++) {
        if (pagesRef.current.has(p) || loadingRef.current.has(p) || failedRef.current.has(p)) continue;
        loadingRef.current.add(p);
        getDiffPage(summary.diffId, p * PAGE_SIZE, PAGE_SIZE)
          .then((page) => {
            pagesRef.current.set(p, page.rows);
            force();
          })
          .catch(() => {
            failedRef.current.add(p);
            force();
          })
          .finally(() => {
            loadingRef.current.delete(p);
          });
      }
    },
    [summary.diffId, summary.totalRows],
  );

  const rangeStart = items.length > 0 ? items[0].index : 0;
  const rangeEnd = items.length > 0 ? items[items.length - 1].index : Math.min(summary.totalRows - 1, 40);
  useEffect(() => {
    ensureRange(rangeStart, rangeEnd);
  }, [ensureRange, rangeStart, rangeEnd]);

  const currentStart =
    currentHunk >= 0 && currentHunk < summary.hunks.length ? summary.hunks[currentHunk].start : -1;
  useEffect(() => {
    if (currentStart < 0) return;
    const raf = requestAnimationFrame(() => {
      virtualizer.scrollToIndex(currentStart, { align: "center" });
    });
    return () => cancelAnimationFrame(raf);
  }, [currentStart, virtualizer]);

  const rowAt = (index: number): DiffRow | undefined => {
    const page = pagesRef.current.get(Math.floor(index / PAGE_SIZE));
    return page?.[index % PAGE_SIZE];
  };

  return (
    <div className="dg-scroll" ref={scrollRef}>
      {summary.totalRows === 0 ? (
        <div className="dg-empty">空文件：没有可显示的内容行</div>
      ) : (
        <div className="dg-canvas" style={{ height: virtualizer.getTotalSize() }}>
          {items.map((vi) => {
            const row = rowAt(vi.index);
            const style = { transform: `translateY(${vi.start}px)`, height: ROW_H };
            if (!row) {
              const failed = failedRef.current.has(Math.floor(vi.index / PAGE_SIZE));
              return (
                <div key={vi.index} className="dg-row dg-row-placeholder" style={style}>
                  <div className="dg-placeholder">{failed ? "该分页加载失败，请重新对比" : "正在加载…"}</div>
                </div>
              );
            }
            if (row.kind === "fold") {
              const foldId = row.foldId ?? 0;
              const expanded = Boolean(row.foldExpanded);
              return (
                <div key={vi.index} className="dg-row dg-row-fold" style={style} data-kind="fold">
                  <button
                    type="button"
                    className="dg-fold-btn"
                    onClick={() => onToggleFold(foldId, !expanded)}
                    title={expanded ? "收起相同行" : "展开相同行"}
                  >
                    <ChevronsUpDown size={13} />
                    <span>
                      {expanded
                        ? `已展开 ${row.hiddenCount ?? 0} 行相同内容 · 点击收起`
                        : `已折叠 ${row.hiddenCount ?? 0} 行相同内容 · 点击展开`}
                    </span>
                  </button>
                </div>
              );
            }
            const isCurrent = vi.index === currentStart;
            const { leftBg, rightBg, leftMark, rightMark } = sideStyles(row.kind);
            return (
              <div
                key={vi.index}
                className={`dg-row${isCurrent ? " is-current" : ""}`}
                style={style}
                data-kind={row.kind}
              >
                <div className={`dg-bar ${barClass(leftBg)}`} />
                <div className={`dg-cell dg-ln dg-bg-${leftBg}`}>{row.leftLine ?? ""}</div>
                <div className={`dg-cell dg-mk dg-bg-${leftBg} dg-fg-${row.kind}`}>{leftMark}</div>
                <div className={`dg-cell dg-tx dg-bg-${leftBg}`} title={row.left ?? undefined}>
                  {row.kind === "modified" && row.left != null && row.right != null
                    ? renderInline(row.left, row.right)
                    : (row.left ?? "")}
                </div>
                <div
                  className={`dg-gutter${isCurrent ? " is-current" : ""}${row.kind !== "same" ? " is-diff" : ""}`}
                />
                <div className={`dg-bar ${barClass(rightBg)}`} />
                <div className={`dg-cell dg-ln dg-bg-${rightBg}`}>{row.rightLine ?? ""}</div>
                <div className={`dg-cell dg-mk dg-bg-${rightBg} dg-fg-${row.kind}`}>{rightMark}</div>
                <div className={`dg-cell dg-tx dg-bg-${rightBg}`} title={row.right ?? undefined}>
                  {row.kind === "modified" && row.left != null && row.right != null
                    ? renderInline(row.right, row.left)
                    : (row.right ?? "")}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
