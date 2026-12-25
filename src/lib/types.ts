export type RowKind = "same" | "added" | "deleted" | "modified";

export interface DiffRow {
  kind: RowKind;
  leftLine: number | null;
  rightLine: number | null;
  left: string | null;
  right: string | null;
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
