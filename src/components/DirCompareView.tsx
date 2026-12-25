import { useEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertCircle,
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  List,
  ListTree,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react";
import logoLight from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-light.svg";
import logoDark from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-dark.svg";
import type { DirEntryStatus, DirNode } from "../lib/types";
import { useCompareStore, type DirFilter } from "../store/compare";
import { ThemeToggle } from "./ThemeToggle";

const ROW_H = 28;

const STATUS_META: Record<DirEntryStatus, { symbol: string; label: string }> = {
  right_only: { symbol: "+", label: "新增" },
  left_only: { symbol: "−", label: "删除" },
  modified: { symbol: "~", label: "修改" },
  same: { symbol: "=", label: "相同" },
};

const FILTER_STATUS: Record<DirFilter, DirEntryStatus | null> = {
  all: null,
  added: "right_only",
  deleted: "left_only",
  modified: "modified",
  same: "same",
};

function formatSize(bytes: number | null): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function rootName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

function nodeMeta(node: DirNode): string {
  if (node.kind === "directory") {
    if (node.status === "left_only") return "仅左侧";
    if (node.status === "right_only") return "仅右侧";
    return "文件夹";
  }
  if (node.kind === "symlink") return "符号链接（未跟随）";
  if (node.status === "left_only") return `仅左侧 · ${formatSize(node.leftSize)}`;
  if (node.status === "right_only") return `仅右侧 · ${formatSize(node.rightSize)}`;
  if (node.status === "same") return formatSize(node.rightSize);
  if (node.leftSize === node.rightSize) return `${formatSize(node.leftSize)} · 内容不同`;
  return `${formatSize(node.leftSize)} → ${formatSize(node.rightSize)}`;
}

export function DirCompareView() {
  const phase = useCompareStore((s) => s.phase);
  const theme = useCompareStore((s) => s.theme);
  const leftPath = useCompareStore((s) => s.leftPath);
  const rightPath = useCompareStore((s) => s.rightPath);
  const dirResult = useCompareStore((s) => s.dirResult);
  const dirFilter = useCompareStore((s) => s.dirFilter);
  const dirShowDiffOnly = useCompareStore((s) => s.dirShowDiffOnly);
  const dirView = useCompareStore((s) => s.dirView);
  const dirExpanded = useCompareStore((s) => s.dirExpanded);
  const dirSelected = useCompareStore((s) => s.dirSelected);
  const dirSortBy = useCompareStore((s) => s.dirSortBy);
  const dirSortAsc = useCompareStore((s) => s.dirSortAsc);
  const error = useCompareStore((s) => s.error);
  const rescanDirectory = useCompareStore((s) => s.rescanDirectory);
  const swap = useCompareStore((s) => s.swap);
  const reset = useCompareStore((s) => s.reset);
  const toggleDirExpand = useCompareStore((s) => s.toggleDirExpand);
  const expandAllDirs = useCompareStore((s) => s.expandAllDirs);
  const collapseAllDirs = useCompareStore((s) => s.collapseAllDirs);
  const setDirFilter = useCompareStore((s) => s.setDirFilter);
  const setDirShowDiffOnly = useCompareStore((s) => s.setDirShowDiffOnly);
  const setDirView = useCompareStore((s) => s.setDirView);
  const setDirSort = useCompareStore((s) => s.setDirSort);
  const openDirEntry = useCompareStore((s) => s.openDirEntry);

  const entries = dirResult?.entries ?? [];
  const stats = dirResult?.stats ?? { added: 0, deleted: 0, modified: 0, same: 0, total: 0, ignored: 0 };
  const warnings = dirResult?.warnings ?? [];
  const loading = phase === "loading";

  const byRel = useMemo(() => new Map(entries.map((e) => [e.relPath, e])), [entries]);
  const childrenMap = useMemo(() => {
    const map = new Map<string, DirNode[]>();
    for (const node of entries) {
      const list = map.get(node.parent);
      if (list) list.push(node);
      else map.set(node.parent, [node]);
    }
    return map;
  }, [entries]);

  // 可见节点集合：命中筛选（或作为命中节点的祖先目录）才显示
  const visibleSet = useMemo(() => {
    const set = new Set<string>();
    const wanted = FILTER_STATUS[dirFilter];
    for (const node of entries) {
      const passDiff = !dirShowDiffOnly || node.status !== "same";
      const passFilter = wanted === null || node.status === wanted;
      if (!passDiff || !passFilter) continue;
      let current = node.relPath;
      while (current) {
        if (set.has(current)) break;
        set.add(current);
        current = byRel.get(current)?.parent ?? "";
      }
    }
    return set;
  }, [entries, byRel, dirShowDiffOnly, dirFilter]);

  const treeRows = useMemo(() => {
    const rows: Array<{ node: DirNode; depth: number }> = [];
    const walk = (parent: string, depth: number) => {
      const list = childrenMap.get(parent) ?? [];
      for (const node of list) {
        if (!visibleSet.has(node.relPath)) continue;
        rows.push({ node, depth });
        if (node.kind === "directory" && dirExpanded.has(node.relPath)) {
          walk(node.relPath, depth + 1);
        }
      }
    };
    walk("", 0);
    return rows;
  }, [childrenMap, visibleSet, dirExpanded]);

  const listRows = useMemo(() => {
    const rank: Record<DirEntryStatus, number> = { right_only: 0, left_only: 1, modified: 2, same: 3 };
    const wanted = FILTER_STATUS[dirFilter];
    const filtered = entries.filter((node) => {
      if (node.kind === "directory") return false;
      if (dirShowDiffOnly && node.status === "same") return false;
      if (wanted !== null && node.status !== wanted) return false;
      return true;
    });
    filtered.sort((a, b) => {
      let cmp = 0;
      if (dirSortBy === "path") {
        cmp = a.relPath.localeCompare(b.relPath);
      } else if (dirSortBy === "status") {
        cmp = rank[a.status] - rank[b.status] || a.relPath.localeCompare(b.relPath);
      } else {
        const aSize = (a.leftSize ?? 0) + (a.rightSize ?? 0);
        const bSize = (b.leftSize ?? 0) + (b.rightSize ?? 0);
        cmp = aSize - bSize || a.relPath.localeCompare(b.relPath);
      }
      return dirSortAsc ? cmp : -cmp;
    });
    return filtered;
  }, [entries, dirShowDiffOnly, dirFilter, dirSortBy, dirSortAsc]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const rowCount = dirView === "tree" ? treeRows.length : listRows.length;
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
  });

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [dirFilter, dirShowDiffOnly, dirView]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F5" || (e.ctrlKey && e.key.toLowerCase() === "r")) {
        e.preventDefault();
        void rescanDirectory();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rescanDirectory]);

  const selectedNode = dirSelected ? byRel.get(dirSelected) ?? null : null;
  const identical = stats.added === 0 && stats.deleted === 0 && stats.modified === 0;

  const chipItems: Array<{ key: DirFilter; label: string; count: number; sym?: string; cls?: string }> = [
    { key: "all", label: "全部", count: stats.total },
    { key: "added", label: "新增", count: stats.added, sym: "+", cls: "cmp-chip-add" },
    { key: "deleted", label: "删除", count: stats.deleted, sym: "−", cls: "cmp-chip-del" },
    { key: "modified", label: "修改", count: stats.modified, sym: "~", cls: "cmp-chip-mod" },
    { key: "same", label: "相同", count: stats.same, sym: "=", cls: "cmp-chip-same" },
  ];

  const sortMark = (by: typeof dirSortBy) => (dirSortBy === by ? (dirSortAsc ? " ↑" : " ↓") : "");

  const handleRowClick = (node: DirNode) => {
    if (node.kind === "directory") {
      toggleDirExpand(node.relPath);
    } else {
      void openDirEntry(node);
    }
  };

  return (
    <div className="ps-compare">
      <header className="ps-top cmp-top">
        <div className="cmp-brand">
          <img src={theme === "dark" ? logoDark : logoLight} alt="PairScope 对镜" />
          <span className="cmp-divider" />
          <span className="cmp-mode">目录对比</span>
          {loading && <span className="cmp-loading">加载中…</span>}
        </div>
        <div className="cmp-actions">
          <ThemeToggle />
          <button
            type="button"
            className="ps-btn ps-btn-sm"
            onClick={() => void rescanDirectory()}
            disabled={loading}
            title="重新扫描目录 (F5 / Ctrl+R)，保留展开与选中状态"
          >
            <RefreshCw size={13} /> 重新扫描
          </button>
          <button
            type="button"
            className="ps-btn ps-btn-sm"
            onClick={() => void swap()}
            disabled={loading}
            title="交换左右两侧并重新扫描"
          >
            <ArrowLeftRight size={13} /> 交换左右
          </button>
          <button type="button" className="ps-btn ps-btn-sm" onClick={reset} title="返回开始页重新选择">
            <X size={13} /> 重新选择
          </button>
        </div>
      </header>

      <div className="dir-head">
        <div className="dir-root">
          <div className="dir-root-top">
            <span className="cmp-side-badge">左</span>
            <FolderOpen size={14} />
            <strong title={leftPath}>{rootName(leftPath)}</strong>
            <span className="dir-root-tag">{leftPath}</span>
          </div>
        </div>
        <div className="dir-head-gutter">目录</div>
        <div className="dir-root dir-root-right">
          <div className="dir-root-top">
            <span className="cmp-side-badge">右</span>
            <FolderOpen size={14} />
            <strong title={rightPath}>{rootName(rightPath)}</strong>
            <span className="dir-root-tag">{rightPath}</span>
          </div>
        </div>
      </div>

      <div className="cmp-toolbar dir-toolbar">
        <div className="cmp-toolbar-left">
          <div className="cmp-chips">
            {chipItems.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`cmp-chip dir-chip-btn${item.cls ? ` ${item.cls}` : ""}${
                  dirFilter === item.key ? " is-active" : ""
                }`}
                aria-pressed={dirFilter === item.key}
                onClick={() => setDirFilter(item.key)}
              >
                {item.sym && <i>{item.sym}</i>}
                {item.count} {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={dirShowDiffOnly}
            className={`cmp-toggle${dirShowDiffOnly ? " is-on" : ""}`}
            onClick={() => setDirShowDiffOnly(!dirShowDiffOnly)}
            title="关闭后同时显示两侧完全相同的条目"
          >
            <span className="cmp-toggle-track">
              <span className="cmp-toggle-thumb" />
            </span>
            仅显示差异
          </button>
        </div>
        <div className="dir-toolbar-right">
          {dirView === "tree" && (
            <>
              <button type="button" className="ps-btn ps-btn-sm" onClick={expandAllDirs}>
                全部展开
              </button>
              <button type="button" className="ps-btn ps-btn-sm" onClick={collapseAllDirs}>
                全部折叠
              </button>
            </>
          )}
          <div className="dir-seg" role="tablist" aria-label="目录视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={dirView === "tree"}
              className={dirView === "tree" ? "is-active" : ""}
              onClick={() => setDirView("tree")}
            >
              <ListTree size={13} /> 目录树
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={dirView === "list"}
              className={dirView === "list" ? "is-active" : ""}
              onClick={() => setDirView("list")}
            >
              <List size={13} /> 差异清单
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="ps-alert dir-alert" role="alert">
          <AlertCircle size={15} />
          <span>{error}</span>
        </div>
      )}

      <div className="cmp-body dir-body">
        {identical && (
          <div className="cmp-identical">两个目录内容完全一致（共 {stats.total} 项）</div>
        )}

        {dirView === "list" && (
          <div className="dir-list-header" role="row">
            <button type="button" onClick={() => setDirSort("status")}>
              状态{sortMark("status")}
            </button>
            <button type="button" onClick={() => setDirSort("path")}>
              相对路径{sortMark("path")}
            </button>
            <button type="button" onClick={() => setDirSort("size")}>
              左侧大小{sortMark("size")}
            </button>
            <button type="button" onClick={() => setDirSort("size")}>
              右侧大小{dirSortBy === "size" ? (dirSortAsc ? " ↑" : " ↓") : ""}
            </button>
          </div>
        )}

        <div className="dir-scroll" ref={scrollRef}>
          <div
            className="dir-virtual"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualizer.getVirtualItems().map((vi) => {
              if (dirView === "tree") {
                const item = treeRows[vi.index];
                if (!item) return null;
                const { node, depth } = item;
                const isDir = node.kind === "directory";
                const isExpanded = isDir && dirExpanded.has(node.relPath);
                const selected = dirSelected === node.relPath;
                const meta = STATUS_META[node.status];
                return (
                  <div
                    key={node.relPath}
                    className={`dir-row dir-tree-row dir-status-${node.status}${selected ? " is-selected" : ""}`}
                    style={{ transform: `translateY(${vi.start}px)`, height: ROW_H }}
                    data-rel={node.relPath}
                    onClick={() => handleRowClick(node)}
                    title={node.relPath}
                  >
                    <span className="dir-indent" style={{ width: depth * 16 }} />
                    {isDir ? (
                      <span className="dir-caret">
                        {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </span>
                    ) : (
                      <span className="dir-caret dir-caret-empty" />
                    )}
                    <span className="dir-icon">
                      {isDir ? (
                        isExpanded ? (
                          <FolderOpen size={14} />
                        ) : (
                          <Folder size={14} />
                        )
                      ) : node.kind === "symlink" ? (
                        <Link2 size={14} />
                      ) : (
                        <FileText size={14} />
                      )}
                    </span>
                    <span className={`dir-badge dir-badge-${node.status}`} title={meta.label}>
                      {meta.symbol}
                    </span>
                    <span className="dir-name">{node.name}</span>
                    {node.caseConflict && (
                      <span className="dir-conflict" title="仅大小写不同的同名条目，不自动合并">
                        <TriangleAlert size={12} /> 大小写冲突
                      </span>
                    )}
                    <span className="dir-meta">{nodeMeta(node)}</span>
                  </div>
                );
              }
              const node = listRows[vi.index];
              if (!node) return null;
              const selected = dirSelected === node.relPath;
              const meta = STATUS_META[node.status];
              return (
                <div
                  key={node.relPath}
                  className={`dir-row dir-list-row dir-status-${node.status}${selected ? " is-selected" : ""}`}
                  style={{ transform: `translateY(${vi.start}px)`, height: ROW_H }}
                  data-rel={node.relPath}
                  onClick={() => handleRowClick(node)}
                  title={node.relPath}
                >
                  <span className="dir-list-status">
                    <span className={`dir-badge dir-badge-${node.status}`}>{meta.symbol}</span>
                    {meta.label}
                  </span>
                  <span className="dir-list-path">{node.relPath}</span>
                  <span className="dir-list-size">{formatSize(node.leftSize)}</span>
                  <span className="dir-list-size">{formatSize(node.rightSize)}</span>
                </div>
              );
            })}
          </div>
          {rowCount === 0 && (
            <div className="dir-empty">
              {entries.length === 0
                ? "两侧目录均为空"
                : dirView === "list"
                  ? "当前筛选下没有匹配的文件"
                  : "当前筛选下没有匹配的条目"}
            </div>
          )}
        </div>
      </div>

      <footer className="cmp-status">
        <span>PairScope 对镜 · 本地对比，不上传任何内容</span>
        <span title={warnings.length > 0 ? warnings.join("\n") : undefined}>
          {selectedNode && (selectedNode.status === "left_only" || selectedNode.status === "right_only")
            ? `${selectedNode.relPath} · ${selectedNode.status === "left_only" ? "仅左侧存在" : "仅右侧存在"} · `
            : ""}
          共 {stats.total} 项 · +{stats.added} 新增 · −{stats.deleted} 删除 · ~{stats.modified} 修改 · ={stats.same}{" "}
          相同 · 已忽略 {stats.ignored} 项
          {warnings.length > 0 ? ` · ${warnings.length} 条警告` : ""}
        </span>
      </footer>
    </div>
  );
}
