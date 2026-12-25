export type RowKind = "same" | "added" | "deleted" | "modified" | "fold";

export interface DiffRow {
  kind: RowKind;
  leftLine: number | null;
  rightLine: number | null;
  left: string | null;
  right: string | null;
  /** 折叠条专用字段（普通行省略） */
  foldId?: number | null;
  hiddenCount?: number | null;
  foldExpanded?: boolean | null;
}

export interface Hunk {
  start: number;
  end: number;
  added: number;
  deleted: number;
  modified: number;
}

export interface DiffStats {
  same: number;
  added: number;
  deleted: number;
  modified: number;
}

export interface FileMeta {
  path: string;
  name: string;
  size: number;
  modifiedUnix: number | null;
  encoding: string;
  newline: string;
  isBinary: boolean;
  hadErrors: boolean;
  lineCount: number;
}

/** 单个路径的基础信息（用于拖拽校验文件/目录）。 */
export interface TargetInfo {
  side: string;
  path: string;
  name: string;
  kind: "file" | "directory";
  size: number | null;
  modifiedUnix: number | null;
  encoding: string | null;
  newline: string | null;
  isBinary: boolean;
  hadErrors: boolean;
  lineCount: number;
}

export interface CompareSummary {
  diffId: string;
  left: FileMeta;
  right: FileMeta;
  stats: DiffStats;
  hunks: Hunk[];
  totalRows: number;
  binary: boolean;
}

export interface DiffPage {
  diffId: string;
  offset: number;
  rows: DiffRow[];
  totalRows: number;
}

export interface FoldToggleResult {
  foldId: number;
  expanded: boolean;
  totalRows: number;
  hunks: Hunk[];
}

export type DirEntryStatus = "same" | "left_only" | "right_only" | "modified";
export type DirNodeKind = "directory" | "file" | "symlink";

export interface DirNode {
  relPath: string;
  name: string;
  parent: string;
  kind: DirNodeKind;
  status: DirEntryStatus;
  leftSize: number | null;
  rightSize: number | null;
  leftMtimeSecs: number | null;
  rightMtimeSecs: number | null;
  caseConflict: boolean;
}

export interface DirStats {
  added: number;
  deleted: number;
  modified: number;
  same: number;
  total: number;
  ignored: number;
}

export interface DirScanResult {
  entries: DirNode[];
  stats: DirStats;
  warnings: string[];
}

export interface SinglePreview {
  side: "left" | "right";
  meta: FileMeta;
  kind: "text" | "binary" | "too_large";
  lines: string[];
  totalLines: number;
}
