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

/** 内置编辑器读取到的文件内容与格式信息。 */
export interface EditableFile {
  path: string;
  text: string;
  encoding: string;
  newline: string;
  size: number;
}

/** 同步方向。 */
export type SyncDirection = "left_to_right" | "right_to_left";

export interface SyncItemResult {
  rel_path: string;
  action: string;
  status: "success" | "skipped" | "failed" | "cancelled";
  message: string | null;
}

export interface SyncReport {
  snapshot_id: string;
  snapshot_dir: string;
  results: SyncItemResult[];
  succeeded: number;
  skipped: number;
  failed: number;
  cancelled: number;
  bytes_written: number;
}

export interface UndoItem {
  rel_path: string;
  action: string;
  ok: boolean;
  message: string | null;
}

export interface UndoReport {
  restored: number;
  removed: number;
  failed: number;
  items: UndoItem[];
}

/** 二进制对比概览信息。 */
export interface BinaryDiffInfo {
  totalRows: number;
  rowSize: number;
  diffRows: number[];
  truncated: boolean;
}

export interface BinaryDiffRow {
  offset: number;
  left: number[];
  right: number[];
}

export interface BinaryDiffPage {
  rows: BinaryDiffRow[];
}

/** 单文件修改的可撤销记录。 */
export interface FileUndoInfo {
  id: string;
  targetPath: string;
  description: string;
  hadBackup: boolean;
  timestamp: number;
}
