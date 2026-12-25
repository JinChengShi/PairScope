import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  CompareSummary,
  DiffPage,
  DirScanResult,
  FoldToggleResult,
  SinglePreview,
  TargetInfo,
} from "./types";
import { compareDemo, getDemoPage, previewDemoFile, scanDemoDirectory, toggleDemoFold } from "./demo";

export interface CompareOptions {
  ignoreWhitespace: boolean;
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
  if (!isTauri()) return compareDemo(leftPath, rightPath, options.ignoreWhitespace);
  return invoke<CompareSummary>("compare_files", {
    leftPath,
    rightPath,
    ignoreWhitespace: options.ignoreWhitespace,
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
