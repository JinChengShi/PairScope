import { create } from "zustand";
import {
  cancelScan as cancelScanApi,
  compareFiles,
  inspectTarget,
  isTauri,
  listenScanProgress,
  overwriteFile as overwriteFileApi,
  pickDirectory,
  pickFile,
  previewFile,
  revealInFolder as revealInFolderApi,
  scanDirectory,
  toggleFold as toggleFoldApi,
  type ScanProgress,
} from "../lib/backend";
import { DEMO_DIR_LEFT_PATH, DEMO_DIR_RIGHT_PATH, DEMO_LEFT_PATH, DEMO_RIGHT_PATH } from "../lib/demo";
import type { CompareSummary, DirNode, DirScanResult, SinglePreview } from "../lib/types";

export type Side = "left" | "right";
export type Phase = "idle" | "loading" | "ready" | "error";
export type Theme = "light" | "dark";
export type TargetKind = "file" | "directory";
export type CompareMode = "file" | "dir" | "single" | null;
export type DirFilter = "all" | "added" | "deleted" | "modified" | "same";
export type DirViewMode = "tree" | "list";
export type DirSortBy = "path" | "status" | "size";

interface CompareState {
  phase: Phase;
  mode: CompareMode;
  leftPath: string;
  rightPath: string;
  leftKind: TargetKind | null;
  rightKind: TargetKind | null;
  summary: CompareSummary | null;
  error: string | null;
  currentHunk: number;
  ignoreWhitespace: boolean;
  ignoreCase: boolean;
  viewVersion: number;
  dirResult: DirScanResult | null;
  singlePreview: SinglePreview | null;
  dirFilter: DirFilter;
  dirShowDiffOnly: boolean;
  dirUseIgnore: boolean;
  dirView: DirViewMode;
  dirExpanded: Set<string>;
  dirSelected: string | null;
  dirSortBy: DirSortBy;
  dirSortAsc: boolean;
  scanProgress: ScanProgress | null;
  theme: Theme;
  pick: (side: Side, kind?: TargetKind) => Promise<void>;
  dropPaths: (paths: string[], sideHint: Side | null) => Promise<void>;
  loadDemo: () => Promise<void>;
  loadDemoDir: () => Promise<void>;
  swap: () => Promise<void>;
  reset: () => void;
  retry: () => Promise<void>;
  setHunk: (index: number) => void;
  nextHunk: () => void;
  prevHunk: () => void;
  setIgnoreWhitespace: (value: boolean) => Promise<void>;
  setIgnoreCase: (value: boolean) => Promise<void>;
  toggleFold: (foldId: number, expanded: boolean) => Promise<void>;
  rescanDirectory: () => Promise<void>;
  cancelScan: () => Promise<void>;
  revealInFolder: (path: string) => Promise<void>;
  overwriteFiles: (source: string, target: string) => Promise<void>;
  toggleDirExpand: (relPath: string) => void;
  expandAllDirs: () => void;
  collapseAllDirs: () => void;
  setDirFilter: (filter: DirFilter) => void;
  setDirShowDiffOnly: (value: boolean) => void;
  setDirUseIgnore: (value: boolean) => void;
  setDirView: (view: DirViewMode) => void;
  setDirSort: (by: DirSortBy) => void;
  selectDirEntry: (relPath: string | null) => void;
  openDirEntry: (node: DirNode) => Promise<void>;
  backToDir: () => void;
  initTheme: () => void;
  toggleTheme: () => void;
}

const THEME_KEY = "pairscope-theme";

function normalizeError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return "发生未知错误";
  }
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

function joinPath(root: string, rel: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  const trimmed = root.replace(/[\\/]+$/, "");
  return `${trimmed}${sep}${rel.split("/").join(sep)}`;
}

type Setter = (partial: Partial<CompareState> | ((state: CompareState) => Partial<CompareState>)) => void;

async function runFileCompare(
  leftPath: string,
  rightPath: string,
  ignoreWhitespace: boolean,
  ignoreCase: boolean,
  set: Setter,
  keepDirResult = false,
): Promise<void> {
  try {
    const summary = await compareFiles(leftPath, rightPath, { ignoreWhitespace, ignoreCase });
    set(() => ({
      phase: "ready",
      mode: "file",
      summary,
      currentHunk: summary.hunks.length > 0 ? 0 : -1,
      error: null,
      viewVersion: 0,
      singlePreview: null,
      ...(keepDirResult ? {} : { dirResult: null, dirSelected: null }),
    }));
  } catch (err) {
    set((state) => {
      if (keepDirResult && state.dirResult) {
        return { phase: "ready", mode: "dir", summary: null, singlePreview: null, error: normalizeError(err), currentHunk: -1 };
      }
      return { phase: "error", mode: null, summary: null, error: normalizeError(err), currentHunk: -1 };
    });
  }
}

async function runDirScan(
  leftPath: string,
  rightPath: string,
  set: Setter,
  useIgnore = true,
): Promise<void> {
  let unlisten: (() => void) | null = null;
  set({ scanProgress: null });
  try {
    if (isTauri()) {
      try {
        unlisten = await listenScanProgress((progress) => set({ scanProgress: progress }));
      } catch {
        unlisten = null;
      }
    }
    const result = await scanDirectory(leftPath, rightPath, { useIgnore });
    set((state) => {
      const hadResult = state.dirResult !== null;
      const dirPaths = result.entries.filter((e) => e.kind === "directory").map((e) => e.relPath);
      let dirExpanded: Set<string>;
      if (!hadResult) {
        dirExpanded = new Set(dirPaths);
      } else {
        const valid = new Set(dirPaths);
        dirExpanded = new Set([...state.dirExpanded].filter((p) => valid.has(p)));
      }
      const selected =
        state.dirSelected && result.entries.some((e) => e.relPath === state.dirSelected)
          ? state.dirSelected
          : null;
      return {
        phase: "ready",
        mode: "dir",
        dirResult: result,
        dirExpanded,
        dirSelected: selected,
        error: null,
        summary: null,
        singlePreview: null,
        currentHunk: -1,
        viewVersion: 0,
        scanProgress: null,
      };
    });
  } catch (err) {
    set((state) => {
      if (state.dirResult && state.mode === "dir") {
        return { phase: "ready", error: normalizeError(err), scanProgress: null };
      }
      return {
        phase: "error",
        mode: null,
        dirResult: null,
        summary: null,
        error: normalizeError(err),
        scanProgress: null,
      };
    });
  } finally {
    unlisten?.();
  }
}

async function startForSelection(
  leftPath: string,
  rightPath: string,
  leftKind: TargetKind | null,
  rightKind: TargetKind | null,
  ignoreWhitespace: boolean,
  ignoreCase: boolean,
  set: Setter,
): Promise<void> {
  if (!leftPath || !rightPath) return;
  if (leftKind === "directory" && rightKind === "directory") {
    await runDirScan(leftPath, rightPath, set);
    return;
  }
  if (leftKind === "file" && rightKind === "file") {
    await runFileCompare(leftPath, rightPath, ignoreWhitespace, ignoreCase, set);
    return;
  }
  set({
    phase: "error",
    mode: null,
    summary: null,
    dirResult: null,
    error: "两侧类型需一致：文件和文件夹无法直接对比，请选择两个文件或两个文件夹",
  });
}

export const useCompareStore = create<CompareState>((set, get) => ({
  phase: "idle",
  mode: null,
  leftPath: "",
  rightPath: "",
  leftKind: null,
  rightKind: null,
  summary: null,
  error: null,
  currentHunk: -1,
  ignoreWhitespace: false,
  ignoreCase: false,
  viewVersion: 0,
  dirResult: null,
  singlePreview: null,
  dirFilter: "all",
  dirShowDiffOnly: true,
  dirUseIgnore: true,
  dirView: "tree",
  dirExpanded: new Set<string>(),
  dirSelected: null,
  dirSortBy: "path",
  dirSortAsc: true,
  scanProgress: null,
  theme: "light",

  pick: async (side, kind = "file") => {
    if (!isTauri()) {
      if (kind === "directory") await get().loadDemoDir();
      else await get().loadDemo();
      return;
    }
    try {
      const title = side === "left" ? "左侧" : "右侧";
      const path =
        kind === "directory"
          ? await pickDirectory(`选择${title}文件夹`)
          : await pickFile(`选择${title}文件`);
      if (!path) return;
      const state = get();
      const leftPath = side === "left" ? path : state.leftPath;
      const rightPath = side === "right" ? path : state.rightPath;
      const leftKind = side === "left" ? kind : state.leftKind;
      const rightKind = side === "right" ? kind : state.rightKind;
      set({
        leftPath,
        rightPath,
        leftKind,
        rightKind,
        error: null,
        summary: null,
        dirResult: null,
        singlePreview: null,
        mode: leftKind === "directory" && rightKind === "directory" ? "dir" : null,
        currentHunk: -1,
        viewVersion: 0,
        phase: leftPath && rightPath ? "loading" : "idle",
      });
      if (leftPath && rightPath) {
        await startForSelection(leftPath, rightPath, leftKind, rightKind, state.ignoreWhitespace, state.ignoreCase, set);
      }
    } catch (err) {
      set({ phase: "error", mode: null, summary: null, error: normalizeError(err) });
    }
  },

  dropPaths: async (paths, sideHint) => {
    const picked = paths.slice(0, 2);
    if (picked.length === 0) return;

    const items: Array<{ path: string; kind: TargetKind }> = [];
    if (isTauri()) {
      for (const path of picked) {
        try {
          const info = await inspectTarget("拖入的文件", path);
          items.push({ path, kind: info.kind === "directory" ? "directory" : "file" });
        } catch (err) {
          set({ phase: "error", mode: null, summary: null, dirResult: null, error: normalizeError(err) });
          return;
        }
      }
    } else {
      for (const path of picked) items.push({ path, kind: "file" });
    }

    const state = get();
    let left = { path: state.leftPath, kind: state.leftKind };
    let right = { path: state.rightPath, kind: state.rightKind };
    if (items.length >= 2) {
      left = items[0];
      right = items[1];
    } else if (sideHint === "left") {
      left = items[0];
    } else if (sideHint === "right") {
      right = items[0];
    } else if (!left.path) {
      left = items[0];
    } else {
      right = items[0];
    }

    if (left.path && right.path) {
      set({
        leftPath: left.path,
        rightPath: right.path,
        leftKind: left.kind,
        rightKind: right.kind,
        error: null,
        mode: left.kind === "directory" && right.kind === "directory" ? "dir" : null,
        phase: "loading",
      });
      await startForSelection(left.path, right.path, left.kind, right.kind, state.ignoreWhitespace, state.ignoreCase, set);
    } else {
      set({
        leftPath: left.path,
        rightPath: right.path,
        leftKind: left.kind,
        rightKind: right.kind,
        error: null,
        phase: "idle",
        summary: null,
        dirResult: null,
        singlePreview: null,
        mode: null,
        currentHunk: -1,
        viewVersion: 0,
      });
    }
  },

  loadDemo: async () => {
    const { ignoreWhitespace, ignoreCase } = get();
    set({
      leftPath: DEMO_LEFT_PATH,
      rightPath: DEMO_RIGHT_PATH,
      leftKind: "file",
      rightKind: "file",
      phase: "loading",
      error: null,
      summary: null,
      dirResult: null,
      singlePreview: null,
      mode: null,
    });
    await runFileCompare(DEMO_LEFT_PATH, DEMO_RIGHT_PATH, ignoreWhitespace, ignoreCase, set);
  },

  loadDemoDir: async () => {
    set({
      leftPath: DEMO_DIR_LEFT_PATH,
      rightPath: DEMO_DIR_RIGHT_PATH,
      leftKind: "directory",
      rightKind: "directory",
      phase: "loading",
      mode: "dir",
      error: null,
      summary: null,
      dirResult: null,
      singlePreview: null,
      dirExpanded: new Set<string>(),
      dirSelected: null,
      dirFilter: "all",
      dirShowDiffOnly: true,
      dirUseIgnore: true,
      dirView: "tree",
    });
    await runDirScan(DEMO_DIR_LEFT_PATH, DEMO_DIR_RIGHT_PATH, set);
  },

  swap: async () => {
    const state = get();
    const { leftPath, rightPath, leftKind, rightKind, summary, dirResult, ignoreWhitespace, ignoreCase } = state;
    const inDirFileContext = state.mode === "file" && Boolean(dirResult) && Boolean(summary);
    if (inDirFileContext && summary) {
      set({ phase: "loading", error: null });
      await runFileCompare(summary.right.path, summary.left.path, ignoreWhitespace, ignoreCase, set, true);
      return;
    }
    if (!leftPath || !rightPath) return;
    set({
      leftPath: rightPath,
      rightPath: leftPath,
      leftKind: rightKind,
      rightKind: leftKind,
      phase: "loading",
      error: null,
    });
    if (leftKind === "directory" && rightKind === "directory") {
      await runDirScan(rightPath, leftPath, set, get().dirUseIgnore);
    } else if (leftKind === "file" && rightKind === "file") {
      await runFileCompare(rightPath, leftPath, ignoreWhitespace, ignoreCase, set);
    } else {
      set({ phase: "idle" });
    }
  },

  reset: () =>
    set({
      phase: "idle",
      mode: null,
      leftPath: "",
      rightPath: "",
      leftKind: null,
      rightKind: null,
      summary: null,
      error: null,
      currentHunk: -1,
      viewVersion: 0,
      dirResult: null,
      singlePreview: null,
      dirFilter: "all",
      dirShowDiffOnly: true,
      dirUseIgnore: true,
      dirView: "tree",
      dirExpanded: new Set<string>(),
      dirSelected: null,
      dirSortBy: "path",
      dirSortAsc: true,
    }),

  retry: async () => {
    const state = get();
    const { leftPath, rightPath, leftKind, rightKind, summary, ignoreWhitespace, ignoreCase, mode } = state;
    set({ phase: "loading", error: null });
    if (mode === "file" && summary) {
      await runFileCompare(summary.left.path, summary.right.path, ignoreWhitespace, ignoreCase, set, Boolean(state.dirResult));
      return;
    }
    if (!leftPath || !rightPath) {
      set({ phase: "idle" });
      return;
    }
    await startForSelection(leftPath, rightPath, leftKind, rightKind, ignoreWhitespace, ignoreCase, set);
  },

  setHunk: (index) => {
    const hunks = get().summary?.hunks ?? [];
    if (hunks.length === 0) return;
    const clamped = Math.max(0, Math.min(hunks.length - 1, index));
    set({ currentHunk: clamped });
  },

  nextHunk: () => {
    const { summary, currentHunk } = get();
    const total = summary?.hunks.length ?? 0;
    if (total === 0) return;
    const next = currentHunk < 0 ? 0 : Math.min(total - 1, currentHunk + 1);
    if (next !== currentHunk) set({ currentHunk: next });
  },

  prevHunk: () => {
    const { summary, currentHunk } = get();
    const total = summary?.hunks.length ?? 0;
    if (total === 0) return;
    const prev = currentHunk < 0 ? 0 : Math.max(0, currentHunk - 1);
    if (prev !== currentHunk) set({ currentHunk: prev });
  },

  setIgnoreWhitespace: async (value) => {
    set({ ignoreWhitespace: value });
    const { summary, dirResult, ignoreCase } = get();
    if (!summary) return;
    set({ phase: "loading", error: null });
    await runFileCompare(summary.left.path, summary.right.path, value, ignoreCase, set, Boolean(dirResult));
  },

  setIgnoreCase: async (value) => {
    set({ ignoreCase: value });
    const { summary, dirResult, ignoreWhitespace } = get();
    if (!summary) return;
    set({ phase: "loading", error: null });
    await runFileCompare(summary.left.path, summary.right.path, ignoreWhitespace, value, set, Boolean(dirResult));
  },

  toggleFold: async (foldId, expanded) => {
    const summary = get().summary;
    if (!summary) return;
    try {
      const result = await toggleFoldApi(summary.diffId, foldId, expanded);
      set((state) => {
        if (!state.summary) return {};
        return {
          summary: { ...state.summary, totalRows: result.totalRows, hunks: result.hunks },
          viewVersion: state.viewVersion + 1,
        };
      });
    } catch (err) {
      console.error("toggleFold failed", err);
    }
  },

  rescanDirectory: async () => {
    const { leftPath, rightPath, mode, dirResult, dirUseIgnore } = get();
    if (!leftPath || !rightPath || mode !== "dir" || !dirResult) return;
    set({ phase: "loading", error: null });
    await runDirScan(leftPath, rightPath, set, dirUseIgnore);
  },

  cancelScan: async () => {
    try {
      await cancelScanApi();
    } catch (err) {
      console.error("cancelScan failed", err);
    }
  },

  revealInFolder: async (path) => {
    try {
      await revealInFolderApi(path);
    } catch (err) {
      set({ error: normalizeError(err) });
    }
  },

  overwriteFiles: async (source, target) => {
    try {
      await overwriteFileApi(source, target);
      const state = get();
      if (state.mode === "dir" || !state.summary) {
        await get().rescanDirectory();
      } else {
        await get().retry();
      }
    } catch (err) {
      set({ error: normalizeError(err) });
    }
  },

  toggleDirExpand: (relPath) =>
    set((state) => {
      const next = new Set(state.dirExpanded);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return { dirExpanded: next };
    }),

  expandAllDirs: () =>
    set((state) => ({
      dirExpanded: new Set(
        (state.dirResult?.entries ?? []).filter((e) => e.kind === "directory").map((e) => e.relPath),
      ),
    })),

  collapseAllDirs: () => set({ dirExpanded: new Set<string>() }),

  setDirFilter: (filter) => set({ dirFilter: filter }),

  setDirShowDiffOnly: (value) => set({ dirShowDiffOnly: value }),

  setDirUseIgnore: (value) => {
    set({ dirUseIgnore: value });
    void get().rescanDirectory();
  },

  setDirView: (view) => set({ dirView: view }),

  setDirSort: (by) =>
    set((state) => ({
      dirSortBy: by,
      dirSortAsc: state.dirSortBy === by ? !state.dirSortAsc : true,
    })),

  selectDirEntry: (relPath) => set({ dirSelected: relPath }),

  openDirEntry: async (node) => {
    const state = get();
    set({ dirSelected: node.relPath });
    if (node.kind === "directory") return;
    const { leftPath, rightPath, ignoreWhitespace, ignoreCase } = state;
    if (!leftPath || !rightPath) return;

    const singleSide = node.status === "left_only" ? "left" : node.status === "right_only" ? "right" : null;
    set({ phase: "loading", error: null });
    if (singleSide) {
      const root = singleSide === "left" ? leftPath : rightPath;
      try {
        const preview = await previewFile(singleSide, joinPath(root, node.relPath));
        set({
          phase: "ready",
          mode: "single",
          singlePreview: preview,
          summary: null,
          error: null,
          currentHunk: -1,
        });
      } catch (err) {
        set({ phase: "ready", mode: "dir", summary: null, singlePreview: null, error: normalizeError(err) });
      }
      return;
    }

    const leftAbs = joinPath(leftPath, node.relPath);
    const rightAbs = joinPath(rightPath, node.relPath);
    try {
      const summary = await compareFiles(leftAbs, rightAbs, { ignoreWhitespace, ignoreCase });
      set({
        phase: "ready",
        mode: "file",
        summary,
        singlePreview: null,
        currentHunk: summary.hunks.length > 0 ? 0 : -1,
        error: null,
        viewVersion: 0,
      });
    } catch (err) {
      set({ phase: "ready", mode: "dir", summary: null, singlePreview: null, error: normalizeError(err) });
    }
  },

  backToDir: () => {
    if (!get().dirResult) return;
    set({
      phase: "ready",
      mode: "dir",
      summary: null,
      singlePreview: null,
      error: null,
      currentHunk: -1,
      viewVersion: 0,
    });
  },

  initTheme: () => {
    const stored = typeof localStorage !== "undefined" ? localStorage.getItem(THEME_KEY) : null;
    const prefersDark =
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
        : false;
    const theme: Theme = stored === "dark" || stored === "light" ? stored : prefersDark ? "dark" : "light";
    applyTheme(theme);
    set({ theme });
  },

  toggleTheme: () => {
    const next: Theme = get().theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // 忽略存储失败
    }
    applyTheme(next);
    set({ theme: next });
  },
}));
