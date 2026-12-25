import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { ReactElement } from "react";
import { AlertCircle, ChevronDown, ChevronUp } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { getBinaryDiffInfo, getBinaryDiffPage } from "../lib/backend";
import type { BinaryDiffInfo, BinaryDiffRow } from "../lib/types";

const ROW_H = 22;
const PAGE_ROWS = 256;
const ROW_SIZE = 16;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function byteCells(bytes: number[], other: number[]) {
  const cells: ReactElement[] = [];
  for (let i = 0; i < ROW_SIZE; i += 1) {
    const value = bytes[i];
    if (value === undefined) {
      cells.push(
        <span key={i} className="bf-byte bf-byte-empty">
          ··
        </span>,
      );
      continue;
    }
    const diff = value !== other[i];
    cells.push(
      <span key={i} className={`bf-byte${diff ? " is-diff" : ""}`}>
        {value.toString(16).padStart(2, "0")}
      </span>,
    );
  }
  return cells;
}

function asciiText(bytes: number[]): string {
  let out = "";
  for (let i = 0; i < ROW_SIZE; i += 1) {
    const value = bytes[i];
    if (value === undefined) out += " ";
    else out += value >= 0x20 && value <= 0x7e ? String.fromCharCode(value) : ".";
  }
  return out;
}

/** 二进制文件十六进制对比视图（按 16 字节一行分页加载，差异字节高亮）。 */
export function BinaryHexView({
  leftPath,
  rightPath,
  leftSize,
  rightSize,
}: {
  leftPath: string;
  rightPath: string;
  leftSize: number;
  rightSize: number;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<Map<number, BinaryDiffRow[]>>(new Map());
  const loadingRef = useRef<Set<number>>(new Set());
  const failedRef = useRef<Set<number>>(new Set());
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [info, setInfo] = useState<BinaryDiffInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [currentDiff, setCurrentDiff] = useState(-1);

  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    setError(null);
    setCurrentDiff(-1);
    pagesRef.current.clear();
    loadingRef.current.clear();
    failedRef.current.clear();
    getBinaryDiffInfo(leftPath, rightPath)
      .then((data) => {
        if (!cancelled) setInfo(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [leftPath, rightPath]);

  const totalRows = info?.totalRows ?? 0;

  const virtualizer = useVirtualizer({
    count: totalRows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 14,
  });
  const items = virtualizer.getVirtualItems();

  const ensureRange = useCallback(
    (startIndex: number, endIndex: number) => {
      if (!info || totalRows <= 0) return;
      const firstPage = Math.floor(Math.max(0, startIndex) / PAGE_ROWS);
      const lastPage = Math.floor(Math.min(totalRows - 1, endIndex) / PAGE_ROWS);
      for (let p = firstPage; p <= lastPage; p += 1) {
        if (pagesRef.current.has(p) || loadingRef.current.has(p) || failedRef.current.has(p)) continue;
        loadingRef.current.add(p);
        getBinaryDiffPage(leftPath, rightPath, p * PAGE_ROWS, PAGE_ROWS)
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
    [info, totalRows, leftPath, rightPath],
  );

  const rangeStart = items.length > 0 ? items[0].index : 0;
  const rangeEnd = items.length > 0 ? items[items.length - 1].index : Math.min(totalRows - 1, 30);
  useEffect(() => {
    ensureRange(rangeStart, rangeEnd);
  }, [ensureRange, rangeStart, rangeEnd]);

  const rowAt = (index: number): BinaryDiffRow | undefined => {
    const page = pagesRef.current.get(Math.floor(index / PAGE_ROWS));
    return page?.[index % PAGE_ROWS];
  };

  const diffRows = info?.diffRows ?? [];

  const jumpDiff = (delta: number) => {
    if (diffRows.length === 0) return;
    const next =
      currentDiff < 0
        ? delta >= 0
          ? 0
          : diffRows.length - 1
        : Math.max(0, Math.min(diffRows.length - 1, currentDiff + delta));
    setCurrentDiff(next);
    virtualizer.scrollToIndex(Number(diffRows[next]), { align: "center" });
  };

  if (error) {
    return (
      <div className="ps-alert dir-alert" role="alert">
        <AlertCircle size={15} />
        <span>{error}</span>
      </div>
    );
  }

  return (
    <div className="bf-wrap">
      <div className="bf-bar">
        <span>
          左 <strong>{formatBytes(leftSize)}</strong>
        </span>
        <span>
          右 <strong>{formatBytes(rightSize)}</strong>
        </span>
        <span>
          共 <strong>{totalRows.toLocaleString()}</strong> 行 · 每行 16 字节
        </span>
        <span>
          差异 <strong>{diffRows.length.toLocaleString()}</strong> 行
          {info?.truncated ? "（仅显示前 5000 处）" : ""}
        </span>
        <span className="bf-bar-spacer" />
        <button
          type="button"
          className="ps-icon-btn"
          onClick={() => jumpDiff(-1)}
          disabled={diffRows.length === 0}
          title="上一处差异"
          aria-label="上一处差异"
        >
          <ChevronUp size={15} />
        </button>
        <span className="bf-nav-count">
          {diffRows.length > 0 ? `${currentDiff >= 0 ? currentDiff + 1 : 0} / ${diffRows.length}` : "0 / 0"}
        </span>
        <button
          type="button"
          className="ps-icon-btn"
          onClick={() => jumpDiff(1)}
          disabled={diffRows.length === 0}
          title="下一处差异"
          aria-label="下一处差异"
        >
          <ChevronDown size={15} />
        </button>
      </div>
      <div className="bf-scroll" ref={scrollRef}>
        {!info ? (
          <div className="bf-placeholder">正在扫描二进制差异…</div>
        ) : totalRows === 0 ? (
          <div className="bf-placeholder">两个文件均为空</div>
        ) : (
          <div className="bf-canvas" style={{ height: virtualizer.getTotalSize() }}>
            {items.map((vi) => {
              const row = rowAt(vi.index);
              const style = { transform: `translateY(${vi.start}px)`, height: ROW_H };
              if (!row) {
                const failed = failedRef.current.has(Math.floor(vi.index / PAGE_ROWS));
                return (
                  <div key={vi.index} className="bf-row" style={style}>
                    <span className="bf-placeholder-cell">
                      {failed ? "该分页加载失败，请重新打开对比" : "正在加载…"}
                    </span>
                  </div>
                );
              }
              const isCurrent = currentDiff >= 0 && Number(diffRows[currentDiff]) === vi.index;
              return (
                <div key={vi.index} className={`bf-row${isCurrent ? " is-current" : ""}`} style={style}>
                  <span className="bf-offset">{row.offset.toString(16).padStart(8, "0")}</span>
                  <span className="bf-hex">{byteCells(row.left, row.right)}</span>
                  <span className="bf-ascii">{asciiText(row.left)}</span>
                  <span className="bf-sep" />
                  <span className="bf-hex">{byteCells(row.right, row.left)}</span>
                  <span className="bf-ascii">{asciiText(row.right)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
