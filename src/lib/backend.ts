import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { confirm, open, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type {
  BinaryDiffInfo,
  BinaryDiffPage,
  CompareSummary,
  DiffPage,
  DirScanResult,
  EditableFile,
  FileUndoInfo,
  FoldToggleResult,
  SinglePreview,
  SyncDirection,
  SyncReport,
  TargetInfo,
  UndoReport,
} from "./types";
import { compareDemo, getDemoPage, previewDemoFile, scanDemoDirectory, toggleDemoFold } from "./demo";

export interface CompareOptions {
  ignoreWhitespace: boolean;
  ignoreCase?: boolean;
}

export interface ScanOptions {
  useIgnore?: boolean;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 打开系统文件选择框；浏览器预览模式返回 null（由调用方切换到示例数据）。 */
export async function pickFile(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({ multiple: false, directory: false, title });
  return typeof selected === "string" ? selected : null;
}

/** 打开系统文件夹选择框；浏览器预览模式返回 null（由调用方切换到示例目录）。 */
export async function pickDirectory(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({ multiple: false, directory: true, title });
  return typeof selected === "string" ? selected : null;
}

export interface ScanProgress {
  /** 遍历阶段为已发现条目数；校验阶段为已哈希文件数 */
  processed: number;
  /** 0 表示遍历发现条目阶段；> 0 表示内容校验阶段的总文件数 */
  total: number;
}

export async function scanDirectory(
  leftPath: string,
  rightPath: string,
  options: ScanOptions = { useIgnore: true },
): Promise<DirScanResult> {
  if (!isTauri()) return scanDemoDirectory();
  return invoke<DirScanResult>("scan_directory", {
    leftPath,
    rightPath,
    useIgnore: options.useIgnore ?? true,
  });
}

export async function cancelScan(): Promise<void> {
  if (!isTauri()) return;
  await invoke("cancel_scan");
}

/** 在系统文件管理器中打开文件所在目录并选中该文件。 */
export async function revealInFolder(path: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("reveal_in_folder", { path });
}

/** 弹出确认对话框（原生对话框；浏览器预览回退到 window.confirm）。 */
export async function confirmAction(message: string, title: string): Promise<boolean> {
  if (!isTauri()) return window.confirm(message);
  return confirm(message, { title, kind: "warning" });
}

/** 读取文本文件供内置编辑器编辑。 */
export async function readFileForEdit(path: string): Promise<EditableFile> {
  if (!isTauri()) throw new Error("浏览器预览不支持编辑文件");
  return invoke<EditableFile>("read_file_for_edit", { path });
}

/** 保存内置编辑器内容（按原编码与换行风格原子写回）。 */
export async function saveFileText(
  path: string,
  text: string,
  encoding: string,
  newline: string,
): Promise<void> {
  if (!isTauri()) return;
  await invoke("save_file_text", { path, text, encoding, newline });
}

/** 用源文件覆盖目标文件。 */
export async function overwriteFile(source: string, target: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("overwrite_file", { source, target });
}

/** 弹出保存对话框，选择报告保存路径。 */
export async function pickSavePath(
  defaultName: string,
  filterName: string,
  extension: string,
): Promise<string | null> {
  if (!isTauri()) return null;
  const path = await saveDialog({
    defaultPath: defaultName,
    filters: [{ name: filterName, extensions: [extension] }],
  });
  return typeof path === "string" ? path : null;
}

/** 写出对比报告文本。 */
export async function writeReport(path: string, content: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("write_report", { path, content });
}

/** 获取最近一次可撤销的文件修改信息（编辑保存 / 整文件覆盖 / 差异块复制）。 */
export async function fileUndoLatest(): Promise<FileUndoInfo | null> {
  if (!isTauri()) return null;
  return invoke<FileUndoInfo | null>("file_undo_latest");
}

/** 撤销最近一次文件修改（恢复备份内容或移除新建文件）。 */
export async function undoFileChange(): Promise<FileUndoInfo> {
  if (!isTauri()) throw new Error("浏览器预览不支持撤销文件修改");
  return invoke<FileUndoInfo>("undo_file_change");
}

/** 把当前差异块在源侧的内容写入目标文件（差异块级合并）。 */
export async function copyHunk(
  diffId: string,
  hunkIndex: number,
  direction: SyncDirection,
  targetPath: string,
): Promise<void> {
  if (!isTauri()) return;
  await invoke("copy_hunk", { diffId, hunkIndex, direction, targetPath });
}

/** 执行批量同步（先快照后原子写入）。 */
export async function syncExecute(
  direction: SyncDirection,
  mirror: boolean,
  deleteMode: boolean,
  selected: string[] | null,
): Promise<SyncReport> {
  if (!isTauri()) throw new Error("浏览器预览不支持同步");
  return invoke<SyncReport>("sync_execute", { direction, mirror, deleteMode, selected });
}

/** 按同步快照撤销上一次同步。 */
export async function syncUndo(snapshotDir: string, targetRoot: string): Promise<UndoReport> {
  if (!isTauri()) throw new Error("浏览器预览不支持撤销同步");
  return invoke<UndoReport>("sync_undo", { snapshotDir, targetRoot });
}

export async function listenScanProgress(handler: (progress: ScanProgress) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<ScanProgress>("scan_progress", (event) => handler(event.payload));
}

/** 单栏预览单侧独有文件；浏览器预览返回内置示例内容。 */
export async function previewFile(side: "left" | "right", path: string): Promise<SinglePreview> {
  if (!isTauri()) return previewDemoFile(side, path);
  return invoke<SinglePreview>("preview_file", { side, path });
}

/** 读取单个路径的基础信息，用于拖拽时校验是文件还是目录。 */
export async function inspectTarget(side: string, path: string): Promise<TargetInfo> {
  if (!isTauri()) {
    return {
      side,
      path,
      name: path.split(/[\\/]/).pop() || path,
      kind: "file",
      size: null,
      modifiedUnix: null,
      encoding: "UTF-8",
      newline: "LF",
      isBinary: false,
      hadErrors: false,
      lineCount: 0,
    };
  }
  return invoke<TargetInfo>("open_target", { side, path });
}

export async function compareFiles(
  leftPath: string,
  rightPath: string,
  options: CompareOptions = { ignoreWhitespace: false },
): Promise<CompareSummary> {
  if (!isTauri()) return compareDemo(leftPath, rightPath, options.ignoreWhitespace, options.ignoreCase ?? false);
  return invoke<CompareSummary>("compare_files", {
    leftPath,
    rightPath,
    ignoreWhitespace: options.ignoreWhitespace,
    ignoreCase: options.ignoreCase ?? false,
  });
}

/** 二进制对比概览：差异行号列表。 */
export async function getBinaryDiffInfo(leftPath: string, rightPath: string): Promise<BinaryDiffInfo> {
  if (!isTauri()) return { totalRows: 0, rowSize: 16, diffRows: [], truncated: false };
  return invoke<BinaryDiffInfo>("binary_diff_info", { leftPath, rightPath });
}

/** 二进制对比分页：按 16 字节一行读取。 */
export async function getBinaryDiffPage(
  leftPath: string,
  rightPath: string,
  rowOffset: number,
  limit: number,
): Promise<BinaryDiffPage> {
  if (!isTauri()) return { rows: [] };
  return invoke<BinaryDiffPage>("binary_diff_page", {
    leftPath,
    rightPath,
    rowOffset,
    limit,
  });
}

export async function getDiffPage(diffId: string, offset: number, limit: number): Promise<DiffPage> {
  if (!isTauri()) return getDemoPage(diffId, offset, limit);
  return invoke<DiffPage>("get_diff_page", { diffId, offset, limit });
}

export async function toggleFold(diffId: string, foldId: number, expanded: boolean): Promise<FoldToggleResult> {
  if (!isTauri()) return toggleDemoFold(diffId, foldId, expanded);
  return invoke<FoldToggleResult>("toggle_fold", { diffId, foldId, expanded });
}
