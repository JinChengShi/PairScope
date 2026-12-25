import type { CompareSummary, DiffPage, DiffRow, DiffStats, Hunk } from "./types";

export const DEMO_LEFT_PATH = "示例/compare.config.ts（基准）";
export const DEMO_RIGHT_PATH = "示例/compare.config.ts（修改后）";
export const DEMO_DIFF_ID = "demo-config";

const LEFT_TEXT = `import { defineConfig } from "pairscope/config";
import { theme } from "./theme";

export default defineConfig({
  product: "PairScope",
  locale: "zh-CN",
  compare: {
    engine: "patience",
    ignoreWhitespace: false,
    ignoreNewlines: true,
    maxFileSizeMb: 20,
  },
  diff: {
    colors: {
      added: "#12A594",
      deleted: "#D95757",
      modified: "#E08A12",
      same: "#5B6678",
    },
    collapseSameLines: 6,
  },
  sync: {
    direction: "left-to-right",
    deleteMode: false,
    snapshotKeep: 10,
    verifyAfterWrite: true,
  },
  window: {
    width: 1440,
    height: 900,
    minWidth: 1180,
    minHeight: 720,
  },
});

export const shortcuts = {
  openLeft: "Ctrl+O",
  openRight: "Ctrl+Shift+O",
  nextChange: "F7",
  clearCache: "Ctrl+Shift+K",
  legacyOpen: "Ctrl+L",
};`;

const RIGHT_TEXT = `import { defineConfig } from "pairscope/config";
import { theme } from "./theme";

export default defineConfig({
  product: "PairScope",
  locale: "zh-CN",
  compare: {
    engine: "patience + myers",
    ignoreWhitespace: true,
    ignoreNewlines: true,
    maxFileSizeMb: 20,
    timeoutMs: 2000,
  },
  diff: {
    colors: {
      added: "#12A594",
      deleted: "#D95757",
      modified: "#E08A12",
      modifiedInline: "#FBE9CC",
      same: "#5B6678",
    },
    collapseSameLines: 8,
  },
  sync: {
    direction: "left-to-right",
    mirrorConfirm: true,
    snapshotKeep: 12,
    verifyAfterWrite: true,
  },
  window: {
    width: 1440,
    height: 900,
    minWidth: 1180,
    minHeight: 720,
  },
});

export const shortcuts = {
  openLeft: "Ctrl+O",
  openRight: "Ctrl+Shift+O",
  nextChange: "F7",
  prevChange: "Shift+F7",
};`;

const HUNK_MERGE_GAP = 2;

function flushBlock(rows: DiffRow[], del: Array<[number, string]>, ins: Array<[number, string]>) {
  const pairs = Math.min(del.length, ins.length);
  for (let i = 0; i < pairs; i++) {
    rows.push({ kind: "modified", leftLine: del[i][0] + 1, rightLine: ins[i][0] + 1, left: del[i][1], right: ins[i][1] });
  }
  for (let i = pairs; i < del.length; i++) {
    rows.push({ kind: "deleted", leftLine: del[i][0] + 1, rightLine: null, left: del[i][1], right: null });
  }
  for (let i = pairs; i < ins.length; i++) {
    rows.push({ kind: "added", leftLine: null, rightLine: ins[i][0] + 1, left: null, right: ins[i][1] });
  }
  del.length = 0;
  ins.length = 0;
}

/** 浏览器预览用的 LCS diff（与 Rust 侧语义一致：相邻删除 + 新增配对为 modified）。 */
function demoDiff(left: string[], right: string[]): DiffRow[] {
  const n = left.length;
  const m = right.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = left[i] === right[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  const del: Array<[number, string]> = [];
  const ins: Array<[number, string]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      flushBlock(rows, del, ins);
      rows.push({ kind: "same", leftLine: i + 1, rightLine: j + 1, left: left[i], right: right[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      del.push([i, left[i]]);
      i++;
    } else {
      ins.push([j, right[j]]);
      j++;
    }
  }
  while (i < n) {
    del.push([i, left[i]]);
    i++;
  }
  while (j < m) {
    ins.push([j, right[j]]);
    j++;
  }
  flushBlock(rows, del, ins);
  return rows;
}

function computeHunks(rows: DiffRow[]): { hunks: Hunk[]; stats: DiffStats } {
  const stats: DiffStats = { same: 0, added: 0, deleted: 0, modified: 0 };
  const hunks: Hunk[] = [];
  let lastDiff = -1;
  rows.forEach((row, idx) => {
    stats[row.kind]++;
    if (row.kind === "same") return;
    const isNewHunk = lastDiff < 0 || idx - lastDiff - 1 > HUNK_MERGE_GAP;
    if (isNewHunk) hunks.push({ start: idx, end: idx, added: 0, deleted: 0, modified: 0 });
    const hunk = hunks[hunks.length - 1];
    hunk.end = idx;
    if (row.kind === "added") hunk.added++;
    else if (row.kind === "deleted") hunk.deleted++;
    else hunk.modified++;
    lastDiff = idx;
  });
  return { hunks, stats };
}

interface DemoData {
  summary: CompareSummary;
  rows: DiffRow[];
}

let cached: DemoData | null = null;

function buildDemo(): DemoData {
  if (cached) return cached;
  const leftLines = LEFT_TEXT.split("\n");
  const rightLines = RIGHT_TEXT.split("\n");
  const rows = demoDiff(leftLines, rightLines);
  const { hunks, stats } = computeHunks(rows);
  const encoder = new TextEncoder();
  const summary: CompareSummary = {
    diffId: DEMO_DIFF_ID,
    left: {
      path: DEMO_LEFT_PATH,
      name: "compare.config.ts",
      size: encoder.encode(LEFT_TEXT).length,
      modifiedUnix: 1766520000,
      encoding: "UTF-8",
      newline: "LF",
      isBinary: false,
      hadErrors: false,
      lineCount: leftLines.length,
    },
    right: {
      path: DEMO_RIGHT_PATH,
      name: "compare.config.ts",
      size: encoder.encode(RIGHT_TEXT).length,
      modifiedUnix: 1766606400,
      encoding: "UTF-8",
      newline: "LF",
      isBinary: false,
      hadErrors: false,
      lineCount: rightLines.length,
    },
    stats,
    hunks,
    totalRows: rows.length,
    binary: false,
  };
  cached = { summary, rows };
  return cached;
}

export async function compareDemo(_leftPath: string, _rightPath: string): Promise<CompareSummary> {
  return buildDemo().summary;
}

export async function getDemoPage(diffId: string, offset: number, limit: number): Promise<DiffPage> {
  const data = buildDemo();
  const rows = data.rows.slice(offset, offset + limit);
  return { diffId, offset, rows, totalRows: data.rows.length };
}
