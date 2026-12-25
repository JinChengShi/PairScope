import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { CompareSummary, DiffPage } from "./types";
import { compareDemo, getDemoPage } from "./demo";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 打开系统文件选择框；浏览器预览模式返回 null（由调用方切换到示例数据）。 */
export async function pickFile(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({ multiple: false, directory: false, title });
  return typeof selected === "string" ? selected : null;
}

export async function compareFiles(leftPath: string, rightPath: string): Promise<CompareSummary> {
  if (!isTauri()) return compareDemo(leftPath, rightPath);
  return invoke<CompareSummary>("compare_files", { leftPath, rightPath });
}

export async function getDiffPage(diffId: string, offset: number, limit: number): Promise<DiffPage> {
  if (!isTauri()) return getDemoPage(diffId, offset, limit);
  return invoke<DiffPage>("get_diff_page", { diffId, offset, limit });
}
