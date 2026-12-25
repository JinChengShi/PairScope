import { useEffect, useRef, useState } from "react";
import { isTauri } from "../lib/backend";
import type { Side } from "../store/compare";

function sideFromPoint(x: number, y: number): Side | null {
  const el = document.elementFromPoint(x, y);
  const zone = el?.closest<HTMLElement>("[data-drop-side]");
  const side = zone?.dataset.dropSide;
  return side === "left" || side === "right" ? side : null;
}

function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

/**
 * 监听系统文件拖拽：
 * - Tauri 桌面端走 Webview 的 drag-drop 事件（拿到真实路径）；
 * - 浏览器预览走标准 HTML5 拖拽事件（退化为文件名）。
 */
export function useFileDrop(onDrop: (paths: string[], sideHint: Side | null) => void) {
  const [isDragging, setIsDragging] = useState(false);
  const [hoverSide, setHoverSide] = useState<Side | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  useEffect(() => {
    if (typeof window === "undefined") return;

    if (!isTauri()) {
      let depth = 0;
      const handleEnter = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth += 1;
        setIsDragging(true);
      };
      const handleOver = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        setHoverSide(sideFromPoint(e.clientX, e.clientY));
      };
      const handleLeave = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        depth = Math.max(0, depth - 1);
        if (depth === 0) {
          setIsDragging(false);
          setHoverSide(null);
        }
      };
      const handleDrop = (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth = 0;
        const files = Array.from(e.dataTransfer?.files ?? []);
        const paths = files.map((file) => {
          const withPath = file as File & { path?: string };
          return withPath.path && withPath.path.length > 0 ? withPath.path : file.name;
        });
        const target = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-drop-side]") : null;
        const sideAttr = target?.dataset.dropSide;
        const sideHint: Side | null =
          sideAttr === "left" || sideAttr === "right" ? sideAttr : sideFromPoint(e.clientX, e.clientY);
        setIsDragging(false);
        setHoverSide(null);
        if (paths.length > 0) onDropRef.current(paths, sideHint);
      };
      window.addEventListener("dragenter", handleEnter);
      window.addEventListener("dragover", handleOver);
      window.addEventListener("dragleave", handleLeave);
      window.addEventListener("drop", handleDrop);
      return () => {
        window.removeEventListener("dragenter", handleEnter);
        window.removeEventListener("dragover", handleOver);
        window.removeEventListener("dragleave", handleLeave);
        window.removeEventListener("drop", handleDrop);
      };
    }

    let unlisten: (() => void) | undefined;
    let disposed = false;
    (async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      const off = await getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        const dpr = window.devicePixelRatio || 1;
        if (payload.type === "enter" || payload.type === "over") {
          setIsDragging(true);
          setHoverSide(sideFromPoint(payload.position.x / dpr, payload.position.y / dpr));
        } else if (payload.type === "drop") {
          const sideHint = sideFromPoint(payload.position.x / dpr, payload.position.y / dpr);
          setIsDragging(false);
          setHoverSide(null);
          if (payload.paths.length > 0) onDropRef.current(payload.paths, sideHint);
        } else if (payload.type === "leave") {
          setIsDragging(false);
          setHoverSide(null);
        }
      });
      if (disposed) off();
      else unlisten = off;
    })().catch((err) => {
      console.error("register tauri drag-drop failed", err);
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return { isDragging, hoverSide };
}
