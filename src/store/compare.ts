import { create } from "zustand";
import { compareFiles, isTauri, pickFile } from "../lib/backend";
import { DEMO_LEFT_PATH, DEMO_RIGHT_PATH } from "../lib/demo";
import type { CompareSummary } from "../lib/types";

export type Side = "left" | "right";
export type Phase = "idle" | "loading" | "ready" | "error";
export type Theme = "light" | "dark";

interface CompareState {
  phase: Phase;
  leftPath: string;
  rightPath: string;
  summary: CompareSummary | null;
  error: string | null;
  currentHunk: number;
  theme: Theme;
  pick: (side: Side) => Promise<void>;
  loadDemo: () => Promise<void>;
  swap: () => Promise<void>;
  reset: () => void;
  retry: () => Promise<void>;
  setHunk: (index: number) => void;
  nextHunk: () => void;
  prevHunk: () => void;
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

type Setter = (partial: Partial<CompareState>) => void;

async function runCompare(leftPath: string, rightPath: string, set: Setter): Promise<void> {
  try {
    const summary = await compareFiles(leftPath, rightPath);
    set({
      phase: "ready",
      summary,
      currentHunk: summary.hunks.length > 0 ? 0 : -1,
      error: null,
    });
  } catch (err) {
    set({ phase: "error", summary: null, error: normalizeError(err), currentHunk: -1 });
  }
}

export const useCompareStore = create<CompareState>((set, get) => ({
  phase: "idle",
  leftPath: "",
  rightPath: "",
  summary: null,
  error: null,
  currentHunk: -1,
  theme: "light",

  pick: async (side) => {
    if (!isTauri()) {
      // 浏览器预览：直接载入示例文件
      await get().loadDemo();
      return;
    }
    try {
      const path = await pickFile(side === "left" ? "选择左侧文件" : "选择右侧文件");
      if (!path) return;
      const state = get();
      const leftPath = side === "left" ? path : state.leftPath;
      const rightPath = side === "right" ? path : state.rightPath;
      set({ leftPath, rightPath, error: null, summary: null, phase: leftPath && rightPath ? "loading" : "idle" });
      if (leftPath && rightPath) await runCompare(leftPath, rightPath, set);
    } catch (err) {
      set({ phase: "error", summary: null, error: normalizeError(err) });
    }
  },

  loadDemo: async () => {
    set({ leftPath: DEMO_LEFT_PATH, rightPath: DEMO_RIGHT_PATH, phase: "loading", error: null, summary: null });
    await runCompare(DEMO_LEFT_PATH, DEMO_RIGHT_PATH, set);
  },

  swap: async () => {
    const { leftPath, rightPath, summary } = get();
    if (!leftPath || !rightPath) return;
    set({ leftPath: rightPath, rightPath: leftPath, phase: "loading", error: null });
    if (!summary) return;
    await runCompare(rightPath, leftPath, set);
  },

  reset: () =>
    set({ phase: "idle", leftPath: "", rightPath: "", summary: null, error: null, currentHunk: -1 }),

  retry: async () => {
    const { leftPath, rightPath } = get();
    if (!leftPath || !rightPath) return;
    set({ phase: "loading", error: null });
    await runCompare(leftPath, rightPath, set);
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
