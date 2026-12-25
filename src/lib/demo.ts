import type {
  CompareSummary,
  DiffPage,
  DiffRow,
  DiffStats,
  DirNode,
  DirScanResult,
  DirStats,
  FoldToggleResult,
  Hunk,
  SinglePreview,
} from "./types";

export const DEMO_LEFT_PATH = "示例/compare.config.ts（基准）";
export const DEMO_RIGHT_PATH = "示例/compare.config.ts（修改后）";
export const DEMO_DIFF_ID = "demo-config";
export const DEMO_DIR_LEFT_PATH = "示例/pairscope-v1";
export const DEMO_DIR_RIGHT_PATH = "示例/pairscope-v2";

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

// 注意 product 行多了一个空格：用于演示「忽略空白」开关的效果
const RIGHT_TEXT = `import { defineConfig } from "pairscope/config";
import { theme } from "./theme";

export default defineConfig({
  product:  "PairScope",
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
const FOLD_THRESHOLD = 6;

function normalizeWhitespace(line: string): string {
  return line.trim().split(/\s+/).filter(Boolean).join(" ");
}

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
function demoDiff(left: string[], right: string[], ignoreWhitespace: boolean, ignoreCase = false): DiffRow[] {
  const norm = (line: string) => {
    let out = ignoreWhitespace ? normalizeWhitespace(line) : line;
    if (ignoreCase) out = out.toLowerCase();
    return out;
  };
  const lk = ignoreWhitespace || ignoreCase ? left.map(norm) : left;
  const rk = ignoreWhitespace || ignoreCase ? right.map(norm) : right;
  const n = left.length;
  const m = right.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = lk[i] === rk[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  const del: Array<[number, string]> = [];
  const ins: Array<[number, string]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (lk[i] === rk[j]) {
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
    if (row.kind === "same") {
      stats.same++;
      return;
    }
    if (row.kind === "added") stats.added++;
    else if (row.kind === "deleted") stats.deleted++;
    else stats.modified++;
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

interface FoldSpan {
  start: number;
  len: number;
}

function findFolds(rows: DiffRow[]): FoldSpan[] {
  const spans: FoldSpan[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind !== "same") {
      i++;
      continue;
    }
    const start = i;
    while (i < rows.length && rows[i].kind === "same") i++;
    const len = i - start;
    if (len > FOLD_THRESHOLD) spans.push({ start, len });
  }
  return spans;
}

function buildView(rows: DiffRow[], folds: FoldSpan[], expanded: Set<number>) {
  const displayRows: DiffRow[] = [];
  const origToView: Array<number | null> = new Array(rows.length).fill(null);
  let fi = 0;
  let r = 0;
  while (r < rows.length) {
    if (fi < folds.length && r === folds[fi].start) {
      const span = folds[fi];
      const isExpanded = expanded.has(fi);
      displayRows.push({
        kind: "fold",
        leftLine: null,
        rightLine: null,
        left: null,
        right: null,
        foldId: fi,
        hiddenCount: span.len,
        foldExpanded: isExpanded,
      });
      if (isExpanded) {
        for (let k = span.start; k < span.start + span.len; k++) {
          origToView[k] = displayRows.length;
          displayRows.push(rows[k]);
        }
      }
      r += span.len;
      fi++;
    } else {
      origToView[r] = displayRows.length;
      displayRows.push(rows[r]);
      r++;
    }
  }
  return { displayRows, origToView };
}

function remapHunks(hunks: Hunk[], origToView: Array<number | null>): Hunk[] {
  return hunks.map((hunk) => ({
    ...hunk,
    start: origToView[hunk.start] ?? hunk.start,
    end: origToView[hunk.end] ?? hunk.end,
  }));
}

interface DemoBase {
  rows: DiffRow[];
  baseHunks: Hunk[];
  folds: FoldSpan[];
  leftLineCount: number;
  rightLineCount: number;
  leftSize: number;
  rightSize: number;
}

let base: DemoBase | null = null;
let expandedFolds = new Set<number>();

export async function compareDemo(
  _leftPath: string,
  _rightPath: string,
  ignoreWhitespace: boolean,
  ignoreCase = false,
): Promise<CompareSummary> {
  const leftLines = LEFT_TEXT.split("\n");
  const rightLines = RIGHT_TEXT.split("\n");
  const rows = demoDiff(leftLines, rightLines, ignoreWhitespace, ignoreCase);
  const { hunks: baseHunks, stats } = computeHunks(rows);
  const encoder = new TextEncoder();
  base = {
    rows,
    baseHunks,
    folds: findFolds(rows),
    leftLineCount: leftLines.length,
    rightLineCount: rightLines.length,
    leftSize: encoder.encode(LEFT_TEXT).length,
    rightSize: encoder.encode(RIGHT_TEXT).length,
  };
  expandedFolds = new Set<number>();
  const { displayRows, origToView } = buildView(base.rows, base.folds, expandedFolds);
  return {
    diffId: DEMO_DIFF_ID,
    left: {
      path: DEMO_LEFT_PATH,
      name: "compare.config.ts",
      size: base.leftSize,
      modifiedUnix: 1766520000,
      encoding: "UTF-8",
      newline: "LF",
      isBinary: false,
      hadErrors: false,
      lineCount: base.leftLineCount,
    },
    right: {
      path: DEMO_RIGHT_PATH,
      name: "compare.config.ts",
      size: base.rightSize,
      modifiedUnix: 1766606400,
      encoding: "UTF-8",
      newline: "LF",
      isBinary: false,
      hadErrors: false,
      lineCount: base.rightLineCount,
    },
    stats,
    hunks: remapHunks(baseHunks, origToView),
    totalRows: displayRows.length,
    binary: false,
  };
}

export async function getDemoPage(diffId: string, offset: number, limit: number): Promise<DiffPage> {
  if (!base) throw new Error("示例对比尚未生成");
  const { displayRows } = buildView(base.rows, base.folds, expandedFolds);
  return {
    diffId,
    offset,
    rows: displayRows.slice(offset, offset + limit),
    totalRows: displayRows.length,
  };
}

export async function toggleDemoFold(
  _diffId: string,
  foldId: number,
  expanded: boolean,
): Promise<FoldToggleResult> {
  if (!base) throw new Error("示例对比尚未生成");
  if (foldId < 0 || foldId >= base.folds.length) throw new Error("折叠区不存在");
  if (expanded) expandedFolds.add(foldId);
  else expandedFolds.delete(foldId);
  const { displayRows, origToView } = buildView(base.rows, base.folds, expandedFolds);
  return {
    foldId,
    expanded,
    totalRows: displayRows.length,
    hunks: remapHunks(base.baseHunks, origToView),
  };
}

type DemoDirSpec = [
  relPath: string,
  kind: DirNode["kind"],
  status: DirNode["status"],
  leftSize?: number | null,
  rightSize?: number | null,
];

const DEMO_DIR_SPECS: DemoDirSpec[] = [
  [".github", "directory", "modified"],
  [".github/workflows", "directory", "modified"],
  [".github/workflows/ci.yml", "file", "modified", 1840, 1902],
  [".gitignore", "file", "same", 82, 82],
  ["LICENSE", "file", "same", 1071, 1071],
  ["README.md", "file", "modified", 2480, 2715],
  ["archive", "directory", "left_only"],
  ["brand", "directory", "same"],
  ["brand/04-color", "directory", "same"],
  ["brand/04-color/tokens.css", "file", "same", 4210, 4210],
  ["docs", "directory", "modified"],
  ["docs/prd-mvp.md", "file", "modified", 16532, 17410],
  ["docs/tech-selection.md", "file", "same", 9310, 9310],
  ["package.json", "file", "modified", 742, 768],
  ["scripts", "directory", "left_only"],
  ["scripts/legacy.mjs", "file", "left_only", 612, null],
  ["src", "directory", "modified"],
  ["src/App.tsx", "file", "modified", 620, 704],
  ["src/components", "directory", "modified"],
  ["src/components/DiffGrid.tsx", "file", "modified", 7420, 7688],
  ["src/components/DirCompareView.tsx", "file", "right_only", null, 9120],
  ["src/components/LegacyTable.tsx", "file", "left_only", 3180, null],
  ["src/lib", "directory", "modified"],
  ["src/lib/backend.ts", "file", "modified", 1640, 2018],
  ["src/lib/demo.ts", "file", "modified", 4820, 5940],
  ["src/lib/types.ts", "file", "modified", 1010, 1420],
  ["src/main.tsx", "file", "same", 310, 310],
  ["src/store", "directory", "modified"],
  ["src/store/compare.ts", "file", "modified", 5120, 6890],
  ["tests", "directory", "right_only"],
  ["tests/tree.spec.ts", "file", "right_only", null, 2210],
];

/** 浏览器预览用的示例目录对比结果（31 个节点，内置忽略 5 项）。 */
export function scanDemoDirectory(): DirScanResult {
  const entries: DirNode[] = DEMO_DIR_SPECS.map(([relPath, kind, status, leftSize, rightSize]) => {
    const idx = relPath.lastIndexOf("/");
    return {
      relPath,
      name: idx >= 0 ? relPath.slice(idx + 1) : relPath,
      parent: idx >= 0 ? relPath.slice(0, idx) : "",
      kind,
      status,
      leftSize: status === "right_only" ? null : (leftSize ?? null),
      rightSize: status === "left_only" ? null : (rightSize ?? null),
      leftMtimeSecs: status === "right_only" ? null : 1766520000,
      rightMtimeSecs: status === "left_only" ? null : 1766606400,
      caseConflict: false,
    };
  });
  const stats: DirStats = { added: 0, deleted: 0, modified: 0, same: 0, total: entries.length, ignored: 5 };
  for (const node of entries) {
    if (node.status === "right_only") stats.added++;
    else if (node.status === "left_only") stats.deleted++;
    else if (node.status === "modified") stats.modified++;
    else stats.same++;
  }
  return { entries, stats, warnings: [] };
}

const DEMO_SINGLE_FILES: Record<string, string> = {
  "src/components/DirCompareView.tsx": `import { useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DirNode } from "../lib/types";
import { useCompareStore } from "../store/compare";

export function DirCompareView() {
  const dirResult = useCompareStore((s) => s.dirResult);
  const dirFilter = useCompareStore((s) => s.dirFilter);
  const dirView = useCompareStore((s) => s.dirView);
  const entries = dirResult?.entries ?? [];
  // 目录树 / 差异清单共用的筛选逻辑……
  return <div className="ps-compare">{/* ... */}</div>;
}`,
  "src/components/LegacyTable.tsx": `import type { DirNode } from "../lib/types";

interface LegacyTableProps {
  rows: DirNode[];
  onPick: (relPath: string) => void;
}

/** 旧版表格视图（已在 v2 中移除，仅左侧存在）。 */
export function LegacyTable({ rows, onPick }: LegacyTableProps) {
  return (
    <table className="legacy-table">
      <tbody>
        {rows.map((row) => (
          <tr key={row.relPath} onClick={() => onPick(row.relPath)}>
            <td>{row.status}</td>
            <td>{row.relPath}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}`,
  "scripts/legacy.mjs": `// v1 构建脚本（已由新的 release 工作流取代）
import { readdirSync, writeFileSync } from "node:fs";

const entries = readdirSync("dist", { withFileTypes: true });
const files = entries.filter((e) => e.isFile()).map((e) => e.name);
writeFileSync("dist/manifest.txt", files.join("\\n"));
console.log(\`legacy check: \${files.length} files\`);`,
  "tests/tree.spec.ts": `import { describe, expect, it } from "vitest";
import { buildTreeRows } from "../src/components/DirCompareView";

describe("目录对比树构建", () => {
  it("仅保留差异节点的祖先目录", () => {
    const rows = buildTreeRows({
      entries: [{ relPath: "src/a.ts", status: "modified", parent: "src" }],
      showDiffOnly: true,
    });
    expect(rows.map((r) => r.relPath)).toEqual(["src", "src/a.ts"]);
  });
});`,
};

/** 浏览器预览用的单栏文件内容；按相对路径后缀匹配示例片段。 */
export function previewDemoFile(side: "left" | "right", path: string): SinglePreview {
  const normalized = path.replace(/\\/g, "/");
  const matchedKey = Object.keys(DEMO_SINGLE_FILES).find((key) => normalized.endsWith(key));
  const content = matchedKey
    ? DEMO_SINGLE_FILES[matchedKey]
    : `// 示例文件：${path}\n// 浏览器预览模式下的单栏预览内容。`;
  const lines = content.split("\n");
  const name = normalized.split("/").pop() || normalized;
  const size = new TextEncoder().encode(content).length;
  return {
    side,
    meta: {
      path,
      name,
      size,
      modifiedUnix: side === "left" ? 1766520000 : 1766606400,
      encoding: "UTF-8",
      newline: "LF",
      isBinary: false,
      hadErrors: false,
      lineCount: lines.length,
    },
    kind: "text",
    lines,
    totalLines: lines.length,
  };
}
