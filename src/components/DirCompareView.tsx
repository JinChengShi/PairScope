import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertCircle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  List,
  ListTree,
  RefreshCw,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import logoLight from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-light.svg";
import logoDark from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-dark.svg";
import type { DirEntryStatus, DirNode, FileUndoInfo, SyncDirection, SyncReport } from "../lib/types";
import { exportDirReport } from "../lib/report";
import {
  confirmAction,
  fileUndoLatest,
  isTauri,
  syncExecute,
  syncUndo,
  undoFileChange,
} from "../lib/backend";
import { useCompareStore, type DirFilter, type Side } from "../store/compare";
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

function joinAbs(root: string, rel: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  const trimmed = root.replace(/[\\/]+$/, "");
  return `${trimmed}${sep}${rel.split("/").join(sep)}`;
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
  const pick = useCompareStore((s) => s.pick);
  const cancelScan = useCompareStore((s) => s.cancelScan);
  const scanProgress = useCompareStore((s) => s.scanProgress);
  const revealInFolder = useCompareStore((s) => s.revealInFolder);
  const overwriteFiles = useCompareStore((s) => s.overwriteFiles);
  const selectDirEntry = useCompareStore((s) => s.selectDirEntry);
  const swap = useCompareStore((s) => s.swap);
  const reset = useCompareStore((s) => s.reset);
  const toggleDirExpand = useCompareStore((s) => s.toggleDirExpand);
  const expandAllDirs = useCompareStore((s) => s.expandAllDirs);
  const collapseAllDirs = useCompareStore((s) => s.collapseAllDirs);
  const setDirFilter = useCompareStore((s) => s.setDirFilter);
  const setDirShowDiffOnly = useCompareStore((s) => s.setDirShowDiffOnly);
  const dirUseIgnore = useCompareStore((s) => s.dirUseIgnore);
  const setDirUseIgnore = useCompareStore((s) => s.setDirUseIgnore);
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

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; node: DirNode } | null>(null);
  const [rootMenu, setRootMenu] = useState<Side | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncDir, setSyncDir] = useState<SyncDirection>("left_to_right");
  const [syncMirror, setSyncMirror] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null);
  const [reportTitle, setReportTitle] = useState("同步完成");
  const [undoInfo, setUndoInfo] = useState<FileUndoInfo | null>(null);
  const [reportBusy, setReportBusy] = useState(false);

  const handleExportReport = async () => {
    if (!dirResult || reportBusy) return;
    setReportBusy(true);
    try {
      const path = await exportDirReport(leftPath, rightPath, dirResult);
      if (path) window.alert(`目录对比报告已导出：\n${path}`);
    } catch (err) {
      window.alert(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
    } finally {
      setReportBusy(false);
    }
  };

  const refreshUndoInfo = async () => {
    try {
      setUndoInfo(await fileUndoLatest());
    } catch {
      setUndoInfo(null);
    }
  };

  useEffect(() => {
    void refreshUndoInfo();
  }, [dirResult]);

  const handleUndoFile = async () => {
    if (!undoInfo) return;
    const ok = await confirmAction(
      `撤销上次文件修改？\n\n${undoInfo.description}\n${undoInfo.targetPath}\n\n${
        undoInfo.hadBackup ? "文件将恢复为修改前的内容。" : "本次新建的文件将被移除。"
      }`,
      "撤销文件修改",
    );
    if (!ok) return;
    try {
      await undoFileChange();
      await rescanDirectory();
      await refreshUndoInfo();
    } catch (err) {
      window.alert(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
    }
  };
  const [lastUndo, setLastUndo] = useState<{
    snapshotDir: string;
    targetRoot: string;
  } | null>(null);

  const syncCandidates = useMemo(
    () => entries.filter((node) => node.kind === "file" && node.status !== "same"),
    [entries],
  );

  useEffect(() => {
    const initial = new Set<string>();
    for (const node of entries) {
      if (node.kind === "file" && (node.status === "left_only" || node.status === "modified")) {
        initial.add(node.relPath);
      }
    }
    setChecked(initial);
  }, [dirResult]);

  const toggleChecked = (relPath: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const anchorRef = useRef<string | null>(null);
  const dragRef = useRef<{ active: boolean; value: boolean } | null>(null);

  useEffect(() => {
    const endDrag = () => {
      dragRef.current = null;
    };
    window.addEventListener("mouseup", endDrag);
    return () => window.removeEventListener("mouseup", endDrag);
  }, []);

  const setCheckedFor = (relPath: string, value: boolean) => {
    setChecked((prev) => {
      if (prev.has(relPath) === value) return prev;
      const next = new Set(prev);
      if (value) next.add(relPath);
      else next.delete(relPath);
      return next;
    });
  };

  /** Shift+单击：按当前可见顺序选中/取消锚点到点击行之间的全部差异文件。 */
  const applyRange = (fromRel: string, toRel: string, value: boolean) => {
    const list = dirView === "tree" ? treeRows.map((item) => item.node) : listRows;
    const fromIndex = list.findIndex((n) => n.relPath === fromRel);
    const toIndex = list.findIndex((n) => n.relPath === toRel);
    if (fromIndex < 0 || toIndex < 0) {
      setCheckedFor(toRel, value);
      return;
    }
    const [lo, hi] = fromIndex <= toIndex ? [fromIndex, toIndex] : [toIndex, fromIndex];
    setChecked((prev) => {
      const next = new Set(prev);
      for (let i = lo; i <= hi; i += 1) {
        const n = list[i];
        if (n.kind !== "file" || n.status === "same") continue;
        if (value) next.add(n.relPath);
        else next.delete(n.relPath);
      }
      return next;
    });
  };

  const allChecked = syncCandidates.length > 0 && syncCandidates.every((n) => checked.has(n.relPath));

  const toggleAllChecked = () => {
    if (allChecked) {
      setChecked(new Set());
    } else {
      setChecked(new Set(syncCandidates.map((n) => n.relPath)));
    }
  };

  const hasSelectedDelete = !syncMirror && syncCandidates.some((n) => {
    if (!checked.has(n.relPath)) return false;
    return syncDir === "left_to_right" ? n.status === "right_only" : n.status === "left_only";
  });
  const allowDelete = syncMirror || hasSelectedDelete;

  const planCounts = useMemo(() => {
    const counts = { copy: 0, overwrite: 0, delete: 0 };
    for (const node of syncCandidates) {
      if (!syncMirror && !checked.has(node.relPath)) continue;
      if (syncDir === "left_to_right") {
        if (node.status === "left_only") counts.copy += 1;
        else if (node.status === "modified") counts.overwrite += 1;
        else if (node.status === "right_only" && allowDelete) counts.delete += 1;
      } else {
        if (node.status === "right_only") counts.copy += 1;
        else if (node.status === "modified") counts.overwrite += 1;
        else if (node.status === "left_only" && allowDelete) counts.delete += 1;
      }
    }
    return counts;
  }, [syncCandidates, syncMirror, checked, syncDir, allowDelete]);
  const planTotal = planCounts.copy + planCounts.overwrite + planCounts.delete;
  const batchLrCount = syncCandidates.filter(
    (n) => checked.has(n.relPath) && n.status !== "right_only",
  ).length;
  const batchRlCount = syncCandidates.filter(
    (n) => checked.has(n.relPath) && n.status !== "left_only",
  ).length;

  const openSyncDialog = () => {
    setSyncError(null);
    setSyncReport(null);
    setReportTitle("同步完成");
    setSyncOpen(true);
  };

  const runBatchCopy = async (dir: SyncDirection) => {
    if (loading || syncing) return;
    const selected = syncCandidates
      .filter(
        (n) =>
          checked.has(n.relPath) &&
          (dir === "left_to_right" ? n.status !== "right_only" : n.status !== "left_only"),
      )
      .map((n) => n.relPath);
    if (selected.length === 0) return;
    const targetLabel = dir === "left_to_right" ? "右侧" : "左侧";
    const ok = await confirmAction(
      `确定把所选的 ${selected.length} 个文件复制/覆盖到${targetLabel}吗？\n\n已存在的同名文件将被覆盖；执行前会自动创建快照，可在完成后撤销。`,
      "复制所选文件",
    );
    if (!ok) return;
    setSyncing(true);
    setSyncError(null);
    setReportTitle("复制完成");
    try {
      const report = await syncExecute(dir, false, false, selected);
      setSyncReport(report);
      setLastUndo({
        snapshotDir: report.snapshot_dir,
        targetRoot: dir === "left_to_right" ? rightPath : leftPath,
      });
      setSyncOpen(true);
      await rescanDirectory();
    } catch (err) {
      setSyncReport(null);
      setSyncError(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
      setSyncOpen(true);
    } finally {
      setSyncing(false);
    }
  };

  const handleSync = async () => {
    if (syncing || planTotal === 0) return;
    setSyncing(true);
    setSyncError(null);
    setReportTitle("同步完成");
    try {
      const selected = syncMirror ? null : Array.from(checked);
      const report = await syncExecute(syncDir, syncMirror, hasSelectedDelete, selected);
      setSyncReport(report);
      setLastUndo({
        snapshotDir: report.snapshot_dir,
        targetRoot: syncDir === "left_to_right" ? rightPath : leftPath,
      });
      await rescanDirectory();
    } catch (err) {
      setSyncError(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleUndo = async () => {
    const item = lastUndo;
    if (!item || undoing) return;
    const ok = await confirmAction(
      "确定撤销本次同步吗？\n\n被覆盖或删除的文件将恢复，本次新建的文件将被移除。",
      "撤销同步",
    );
    if (!ok) return;
    setUndoing(true);
    setSyncError(null);
    setSyncOpen(true);
    try {
      const report = await syncUndo(item.snapshotDir, item.targetRoot);
      setLastUndo(null);
      setSyncReport(null);
      if (report.failed > 0) {
        setSyncError(`撤销完成，但有 ${report.failed} 项恢复失败`);
      } else {
        setSyncOpen(false);
      }
      await rescanDirectory();
    } catch (err) {
      setSyncError(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
    } finally {
      setUndoing(false);
    }
  };

  useEffect(() => {
    if (!rootMenu) return;
    const close = () => setRootMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [rootMenu]);

  const renderRootMenu = (side: Side) => {
    if (rootMenu !== side) return null;
    return (
      <div className="dir-root-menu" role="menu" onMouseDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          role="menuitem"
          className="dir-ctx-item"
          onClick={() => {
            setRootMenu(null);
            void pick(side, "directory");
          }}
        >
          <FolderOpen size={13} /> 选择文件夹…
        </button>
        <button
          type="button"
          role="menuitem"
          className="dir-ctx-item"
          onClick={() => {
            setRootMenu(null);
            void pick(side, "file");
          }}
        >
          <FileText size={13} /> 选择文件…
        </button>
      </div>
    );
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  const openRowMenu = (e: ReactMouseEvent, node: DirNode) => {
    if (node.kind !== "file" || !isTauri()) return;
    e.preventDefault();
    e.stopPropagation();
    selectDirEntry(node.relPath);
    setCtxMenu({ x: e.clientX, y: e.clientY, node });
  };

  const handleOverwrite = async (source: string, target: string) => {
    const ok = await confirmAction(
      `确定覆盖文件吗？\n\n源：${source}\n目标：${target}\n\n覆盖前会自动备份原文件，可点击「撤销修改」恢复。`,
      "覆盖文件",
    );
    if (ok) {
      await overwriteFiles(source, target);
      await refreshUndoInfo();
    }
  };

  const ctxItems: Array<{
    key: string;
    label: string;
    path: string;
    action: "reveal" | "copy" | "batch";
    source?: string;
    target?: string;
    batchDir?: SyncDirection;
  }> = [];
  if (ctxMenu) {
    const { node } = ctxMenu;
    const leftAbs = joinAbs(leftPath, node.relPath);
    const rightAbs = joinAbs(rightPath, node.relPath);
    if (batchLrCount > 0) {
      ctxItems.push({
        key: "batch-lr",
        action: "batch",
        label: `复制所选 ${batchLrCount} 项到右侧`,
        path: rightPath,
        batchDir: "left_to_right",
      });
    }
    if (batchRlCount > 0) {
      ctxItems.push({
        key: "batch-rl",
        action: "batch",
        label: `复制所选 ${batchRlCount} 项到左侧`,
        path: leftPath,
        batchDir: "right_to_left",
      });
    }
    if (node.status !== "right_only") {
      ctxItems.push({
        key: "reveal-left",
        action: "reveal",
        label: node.status === "left_only" ? "打开文件所在目录" : "打开左侧文件所在目录",
        path: leftAbs,
      });
    }
    if (node.status !== "left_only") {
      ctxItems.push({
        key: "reveal-right",
        action: "reveal",
        label: node.status === "right_only" ? "打开文件所在目录" : "打开右侧文件所在目录",
        path: rightAbs,
      });
    }
    if (node.status === "modified") {
      ctxItems.push({
        key: "copy-lr",
        action: "copy",
        label: "用左侧覆盖右侧",
        path: rightAbs,
        source: leftAbs,
        target: rightAbs,
      });
      ctxItems.push({
        key: "copy-rl",
        action: "copy",
        label: "用右侧覆盖左侧",
        path: leftAbs,
        source: rightAbs,
        target: leftAbs,
      });
    } else if (node.status === "left_only") {
      ctxItems.push({
        key: "copy-lr",
        action: "copy",
        label: "复制到右侧目录",
        path: rightAbs,
        source: leftAbs,
        target: rightAbs,
      });
    } else if (node.status === "right_only") {
      ctxItems.push({
        key: "copy-rl",
        action: "copy",
        label: "复制到左侧目录",
        path: leftAbs,
        source: rightAbs,
        target: leftAbs,
      });
    }
  }

  const chipItems: Array<{ key: DirFilter; label: string; count: number; sym?: string; cls?: string }> = [
    { key: "all", label: "全部", count: stats.total },
    { key: "added", label: "新增", count: stats.added, sym: "+", cls: "cmp-chip-add" },
    { key: "deleted", label: "删除", count: stats.deleted, sym: "−", cls: "cmp-chip-del" },
    { key: "modified", label: "修改", count: stats.modified, sym: "~", cls: "cmp-chip-mod" },
    { key: "same", label: "相同", count: stats.same, sym: "=", cls: "cmp-chip-same" },
  ];

  const sortMark = (by: typeof dirSortBy) => (dirSortBy === by ? (dirSortAsc ? " ↑" : " ↓") : "");

  const handleRowClick = (node: DirNode) => {
    // 目录：单击展开/折叠；文件：选中与勾选在鼠标按下时处理，双击才打开
    if (node.kind === "directory") {
      toggleDirExpand(node.relPath);
    }
  };

  const handleRowMouseDown = (node: DirNode, e: ReactMouseEvent) => {
    if (node.kind !== "file" || e.button !== 0) return;
    selectDirEntry(node.relPath);
    if (node.status === "same") return;
    if (e.shiftKey && anchorRef.current) {
      e.preventDefault();
      const value = !checked.has(node.relPath);
      applyRange(anchorRef.current, node.relPath, value);
      return;
    }
    anchorRef.current = node.relPath;
    const value = !checked.has(node.relPath);
    setCheckedFor(node.relPath, value);
    dragRef.current = { active: true, value };
    e.preventDefault();
  };

  const handleRowMouseEnter = (node: DirNode) => {
    const drag = dragRef.current;
    if (!drag?.active) return;
    if (node.kind !== "file" || node.status === "same") return;
    setCheckedFor(node.relPath, drag.value);
  };

  const handleRowDoubleClick = (node: DirNode) => {
    if (node.kind === "file") void openDirEntry(node);
  };

  const rowTitle = (node: DirNode) =>
    node.kind === "file" && node.status !== "same"
      ? `${node.relPath} · 单击勾选，Shift+单击选范围，拖动可多选，双击打开`
      : node.kind === "file"
        ? `${node.relPath} · 双击打开`
        : node.relPath;

  return (
    <div className="ps-compare">
      <header className="ps-top cmp-top">
        <div className="cmp-brand">
          <img src={theme === "dark" ? logoDark : logoLight} alt="PairScope 对镜" />
          <span className="cmp-divider" />
          <span className="cmp-mode">目录对比</span>
          {loading && (
            <span className="cmp-loading">
              {scanProgress
                ? scanProgress.total > 0
                  ? `校验内容 ${scanProgress.processed}/${scanProgress.total}`
                  : `已发现 ${scanProgress.processed} 项`
                : "加载中…"}
            </span>
          )}
        </div>
        <div className="cmp-actions">
          <ThemeToggle />
          {loading && (
            <button type="button" className="ps-btn ps-btn-sm" onClick={() => void cancelScan()}>
              <X size={13} /> 取消扫描
            </button>
          )}
          {undoInfo && (
            <button
              type="button"
              className="ps-btn ps-btn-sm"
              onClick={() => void handleUndoFile()}
              disabled={loading}
              title={`撤销上次文件修改：${undoInfo.description} · ${undoInfo.targetPath}`}
            >
              <Undo2 size={13} /> 撤销修改
            </button>
          )}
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
            onClick={() => void handleExportReport()}
            disabled={loading || reportBusy || !dirResult}
            title="把当前目录对比结果导出为 HTML 报告"
          >
            <Download size={13} /> {reportBusy ? "导出中…" : "导出报告"}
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
          <button
            type="button"
            className={`dir-root-pick${rootMenu === "left" ? " is-open" : ""}`}
            disabled={loading}
            aria-haspopup="menu"
            aria-expanded={rootMenu === "left"}
            title="点击重新选择左侧目录或文件"
            onClick={() => setRootMenu(rootMenu === "left" ? null : "left")}
          >
            <span className="dir-root-top">
              <span className="cmp-side-badge">左</span>
              <FolderOpen size={14} />
              <strong title={leftPath}>{rootName(leftPath)}</strong>
              <span className="dir-root-tag">{leftPath}</span>
            </span>
            <ChevronDown size={13} className="dir-root-caret" />
          </button>
          {renderRootMenu("left")}
        </div>
        <div className="dir-head-gutter">目录</div>
        <div className="dir-root dir-root-right">
          <button
            type="button"
            className={`dir-root-pick${rootMenu === "right" ? " is-open" : ""}`}
            disabled={loading}
            aria-haspopup="menu"
            aria-expanded={rootMenu === "right"}
            title="点击重新选择右侧目录或文件"
            onClick={() => setRootMenu(rootMenu === "right" ? null : "right")}
          >
            <span className="dir-root-top">
              <span className="cmp-side-badge">右</span>
              <FolderOpen size={14} />
              <strong title={rightPath}>{rootName(rightPath)}</strong>
              <span className="dir-root-tag">{rightPath}</span>
            </span>
            <ChevronDown size={13} className="dir-root-caret" />
          </button>
          {renderRootMenu("right")}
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
          <button
            type="button"
            role="switch"
            aria-checked={dirUseIgnore}
            disabled={loading}
            className={`cmp-toggle${dirUseIgnore ? " is-on" : ""}`}
            onClick={() => setDirUseIgnore(!dirUseIgnore)}
            title="忽略 .git、node_modules 等常见目录与文件，关闭后重新扫描全部内容"
          >
            <span className="cmp-toggle-track">
              <span className="cmp-toggle-thumb" />
            </span>
            忽略规则
          </button>
          {syncCandidates.length > 0 && (
            <>
              <label className="dir-select-all" title="勾选/取消全部差异文件">
                <input
                  type="checkbox"
                  checked={allChecked}
                  onChange={toggleAllChecked}
                  disabled={loading}
                />
                已选 {syncMirror ? syncCandidates.length : checked.size}/{syncCandidates.length}
              </label>
              <button
                type="button"
                className="ps-btn ps-btn-sm"
                onClick={toggleAllChecked}
                disabled={loading}
                title="全选/取消全选全部差异文件"
              >
                {allChecked ? "取消全选" : "全选"}
              </button>
            </>
          )}
          {checked.size > 0 && (
            <>
              <button
                type="button"
                className="ps-btn ps-btn-sm"
                disabled={loading || syncing || batchLrCount === 0}
                onClick={() => void runBatchCopy("left_to_right")}
                title="把勾选且左侧存在的文件复制/覆盖到右侧（支持多选）"
              >
                <ArrowRight size={13} /> 复制到右侧{batchLrCount > 0 ? ` (${batchLrCount})` : ""}
              </button>
              <button
                type="button"
                className="ps-btn ps-btn-sm"
                disabled={loading || syncing || batchRlCount === 0}
                onClick={() => void runBatchCopy("right_to_left")}
                title="把勾选且右侧存在的文件复制/覆盖到左侧（支持多选）"
              >
                <ArrowLeft size={13} /> 复制到左侧{batchRlCount > 0 ? ` (${batchRlCount})` : ""}
              </button>
            </>
          )}
        </div>
        <div className="dir-toolbar-right">
          <button
            type="button"
            className="ps-btn ps-btn-sm ps-btn-primary"
            onClick={openSyncDialog}
            disabled={loading || syncCandidates.length === 0}
            title="根据勾选项批量同步到另一侧（先快照，可撤销）"
          >
            <ArrowLeftRight size={13} /> 同步…
          </button>
          {lastUndo && (
            <button
              type="button"
              className="ps-btn ps-btn-sm"
              onClick={() => void handleUndo()}
              disabled={loading || undoing}
              title="撤销上一次同步（恢复被覆盖文件并移除新建文件）"
            >
              <Undo2 size={13} /> {undoing ? "撤销中…" : "撤销同步"}
            </button>
          )}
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
            <span className="dir-check-slot" />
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
                    onMouseDown={(e) => handleRowMouseDown(node, e)}
                    onMouseEnter={() => handleRowMouseEnter(node)}
                    onDoubleClick={() => handleRowDoubleClick(node)}
                    onContextMenu={(e) => openRowMenu(e, node)}
                    title={rowTitle(node)}
                  >
                    <span className="dir-indent" style={{ width: depth * 16 }} />
                    <span className="dir-check-slot">
                      {!isDir && node.kind === "file" && node.status !== "same" && (
                        <input
                          type="checkbox"
                          className="dir-check"
                          checked={checked.has(node.relPath)}
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onChange={() => {
                            anchorRef.current = node.relPath;
                            toggleChecked(node.relPath);
                          }}
                          title="勾选以参与同步"
                        />
                      )}
                    </span>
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
                  onMouseDown={(e) => handleRowMouseDown(node, e)}
                  onMouseEnter={() => handleRowMouseEnter(node)}
                  onDoubleClick={() => handleRowDoubleClick(node)}
                  onContextMenu={(e) => openRowMenu(e, node)}
                  title={rowTitle(node)}
                >
                  <span className="dir-check-slot">
                    {node.status !== "same" && (
                      <input
                        type="checkbox"
                        className="dir-check"
                        checked={checked.has(node.relPath)}
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                        onChange={() => {
                          anchorRef.current = node.relPath;
                          toggleChecked(node.relPath);
                        }}
                        title="勾选以参与同步"
                      />
                    )}
                  </span>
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

      {syncOpen && (
        <div className="ps-modal-mask" role="dialog" aria-modal="true" aria-label="目录同步">
          <div className="ps-modal ps-sync-modal">
            {syncReport ? (
              <>
                <div className="ps-modal-head">
                  <div className="ps-modal-title">
                    <strong>{reportTitle}</strong>
                    <span className="ps-modal-sub" title={syncReport.snapshot_dir}>
                      快照：{syncReport.snapshot_dir}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ps-icon-btn"
                    onClick={() => {
                      setSyncOpen(false);
                      setSyncReport(null);
                    }}
                    title="关闭"
                    aria-label="关闭"
                  >
                    <X size={15} />
                  </button>
                </div>
                <div className="sync-stats">
                  <span className="sync-stat sync-stat-ok">成功 {syncReport.succeeded}</span>
                  <span className="sync-stat">跳过 {syncReport.skipped}</span>
                  <span className="sync-stat sync-stat-fail">失败 {syncReport.failed}</span>
                  {syncReport.cancelled > 0 && <span className="sync-stat">取消 {syncReport.cancelled}</span>}
                  <span className="sync-stat">写入 {formatSize(syncReport.bytes_written)}</span>
                </div>
                {syncError && (
                  <div className="ps-alert" role="alert">
                    <AlertCircle size={15} />
                    <span>{syncError}</span>
                  </div>
                )}
                {(syncReport.failed > 0 || syncReport.skipped > 0) && (
                  <div className="sync-result-list">
                    {syncReport.results
                      .filter((item) => item.status !== "success")
                      .slice(0, 200)
                      .map((item) => (
                        <div key={`${item.rel_path}-${item.action}`} className="sync-result-row">
                          <span className={`sync-result-status sync-result-${item.status}`}>
                            {item.status === "failed" ? "失败" : item.status === "skipped" ? "跳过" : "取消"}
                          </span>
                          <span className="sync-result-path" title={item.rel_path}>
                            {item.rel_path}
                          </span>
                          <span className="sync-result-msg">{item.message ?? ""}</span>
                        </div>
                      ))}
                  </div>
                )}
                <div className="ps-modal-foot">
                  <span className="ps-modal-hint">已自动创建快照，可撤销本次更改</span>
                  {lastUndo && (
                    <button
                      type="button"
                      className="ps-btn ps-btn-sm"
                      onClick={() => void handleUndo()}
                      disabled={undoing}
                    >
                      <Undo2 size={13} /> {undoing ? "撤销中…" : "撤销本次同步"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="ps-btn ps-btn-sm ps-btn-primary"
                    onClick={() => {
                      setSyncOpen(false);
                      setSyncReport(null);
                    }}
                  >
                    完成
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="ps-modal-head">
                  <div className="ps-modal-title">
                    <strong>批量同步</strong>
                    <span className="ps-modal-sub">
                      左侧 {leftPath} ↔ 右侧 {rightPath}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ps-icon-btn"
                    onClick={() => setSyncOpen(false)}
                    disabled={syncing}
                    title="关闭"
                    aria-label="关闭"
                  >
                    <X size={15} />
                  </button>
                </div>
                <div className="sync-form">
                  <div className="sync-field">
                    <span className="sync-label">同步方向</span>
                    <div className="sync-dir-group">
                      <button
                        type="button"
                        className={`sync-dir-btn${syncDir === "left_to_right" ? " is-active" : ""}`}
                        onClick={() => setSyncDir("left_to_right")}
                      >
                        <ArrowRight size={13} /> 左侧 → 右侧
                      </button>
                      <button
                        type="button"
                        className={`sync-dir-btn${syncDir === "right_to_left" ? " is-active" : ""}`}
                        onClick={() => setSyncDir("right_to_left")}
                      >
                        <ArrowLeft size={13} /> 右侧 → 左侧
                      </button>
                    </div>
                  </div>
                  <label className="sync-option">
                    <input
                      type="checkbox"
                      checked={syncMirror}
                      onChange={(e) => setSyncMirror(e.target.checked)}
                    />
                    <span>
                      <strong>镜像同步</strong>
                      <small>忽略勾选，把源侧完整镜像到目标侧，并删除目标侧多余文件</small>
                    </span>
                  </label>
                  <div className="sync-summary">
                    {syncMirror ? "将处理全部差异文件：" : `已勾选 ${checked.size} 项：`}
                    复制 {planCounts.copy} · 覆盖 {planCounts.overwrite} · 删除 {planCounts.delete}
                  </div>
                  {planCounts.delete > 0 && (
                    <div className="ps-alert sync-warn">
                      <TriangleAlert size={15} />
                      <span>包含删除操作，目标侧对应文件将被移除（可从快照撤销）。</span>
                    </div>
                  )}
                  {syncError && (
                    <div className="ps-alert" role="alert">
                      <AlertCircle size={15} />
                      <span>{syncError}</span>
                    </div>
                  )}
                </div>
                <div className="ps-modal-foot">
                  <span className="ps-modal-hint">执行前自动创建快照，支持一键撤销</span>
                  <button
                    type="button"
                    className="ps-btn ps-btn-sm"
                    onClick={() => setSyncOpen(false)}
                    disabled={syncing}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="ps-btn ps-btn-sm ps-btn-primary"
                    onClick={() => void handleSync()}
                    disabled={syncing || planTotal === 0}
                  >
                    {syncing ? "同步中…" : `执行同步（${planTotal} 项）`}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {ctxMenu && ctxItems.length > 0 && (
        <div
          className="dir-ctx-menu"
          role="menu"
          style={{
            left: Math.max(8, Math.min(ctxMenu.x, window.innerWidth - 244)),
            top: Math.max(8, Math.min(ctxMenu.y, window.innerHeight - (ctxItems.length * 34 + 70))),
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="dir-ctx-title" title={ctxMenu.node.relPath}>
            {ctxMenu.node.name}
          </div>
          {ctxItems.map((item, index) => {
            const prev = index > 0 ? ctxItems[index - 1] : null;
            const groupOf = (action: string) => (action === "reveal" ? "reveal" : "copy");
            const showSeparator = prev !== null && groupOf(prev.action) !== groupOf(item.action);
            return (
              <Fragment key={item.key}>
                {showSeparator && <div className="dir-ctx-sep" />}
                <button
                  type="button"
                  role="menuitem"
                  className="dir-ctx-item"
                  title={
                    item.action === "copy" && item.source && item.target
                      ? `${item.source} → ${item.target}`
                      : item.action === "batch"
                        ? `已勾选 ${checked.size} 项`
                        : item.path
                  }
                  onClick={() => {
                    setCtxMenu(null);
                    if (item.action === "batch" && item.batchDir) {
                      void runBatchCopy(item.batchDir);
                    } else if (item.action === "copy" && item.source && item.target) {
                      void handleOverwrite(item.source, item.target);
                    } else {
                      void revealInFolder(item.path);
                    }
                  }}
                >
                  {item.action === "reveal" ? <FolderOpen size={13} /> : <Copy size={13} />} {item.label}
                </button>
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
