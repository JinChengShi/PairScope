import { useEffect, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { FolderOpen, TriangleAlert, X } from "lucide-react";
import logoLight from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-light.svg";
import logoDark from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-dark.svg";
import type { SinglePreview } from "../lib/types";
import { useCompareStore } from "../store/compare";
import { ThemeToggle } from "./ThemeToggle";

const ROW_H = 24;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function SinglePreviewView() {
  const preview = useCompareStore((s) => s.singlePreview) as SinglePreview | null;
  const theme = useCompareStore((s) => s.theme);
  const dirResult = useCompareStore((s) => s.dirResult);
  const backToDir = useCompareStore((s) => s.backToDir);
  const reset = useCompareStore((s) => s.reset);

  const scrollRef = useRef<HTMLDivElement>(null);
  const lineCount = preview && preview.kind === "text" ? preview.lines.length : 0;
  const virtualizer = useVirtualizer({
    count: lineCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 20,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dirResult) {
        e.preventDefault();
        backToDir();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirResult, backToDir]);

  if (!preview) return null;
  const { side, meta, kind } = preview;
  const sideLabel = side === "left" ? "仅左侧存在" : "仅右侧存在";
  const sideSymbol = side === "left" ? "−" : "+";
  const otherSide = side === "left" ? "右侧" : "左侧";
  const metaBits = [
    formatSize(meta.size),
    kind === "text" ? meta.encoding : null,
    kind === "text" && meta.newline !== "None" ? meta.newline : null,
    kind === "text" ? `${preview.totalLines} 行` : null,
  ].filter((item): item is string => Boolean(item));

  return (
    <div className="ps-compare">
      <header className="ps-top cmp-top">
        <div className="cmp-brand">
          <img src={theme === "dark" ? logoDark : logoLight} alt="PairScope 对镜" />
          <span className="cmp-divider" />
          <span className="cmp-mode">单文件预览</span>
        </div>
        <div className="cmp-actions">
          {dirResult && (
            <button type="button" className="ps-btn ps-btn-sm ps-btn-back" onClick={backToDir} title="返回目录对比 (Esc)">
              <FolderOpen size={13} /> 返回目录
            </button>
          )}
          <ThemeToggle />
          <button type="button" className="ps-btn ps-btn-sm" onClick={reset} title="返回开始页重新选择">
            <X size={13} /> 重新选择
          </button>
        </div>
      </header>

      <div className={`sp-head sp-side-${side}`}>
        <div className="sp-head-main">
          <div className="sp-head-row">
            <span className="cmp-side-badge">{side === "left" ? "左" : "右"}</span>
            <strong className="sp-file-name" title={meta.name}>
              {meta.name}
            </strong>
            <span className={`sp-side-tag sp-side-tag-${side}`}>
              {sideSymbol} {sideLabel}
            </span>
            <span className="cmp-file-meta">
              {metaBits.join(" · ")}
              {meta.hadErrors ? " · 编码可能识别有误" : ""}
            </span>
          </div>
          <div className="sp-file-path" title={meta.path}>
            {meta.path}
          </div>
        </div>
      </div>

      <div className={`sp-banner sp-banner-${side}`} role="status">
        <TriangleAlert size={14} />
        <span>
          {sideLabel}：{otherSide}没有对应文件，无法进行双栏对比
          {kind === "text" ? "；以下为单栏内容预览。" : "。"}
        </span>
      </div>

      <div className="cmp-body sp-body">
        {kind === "text" ? (
          <div className="sp-viewer">
            <div className="sp-scroll" ref={scrollRef}>
              <div className="sp-virtual" style={{ height: virtualizer.getTotalSize() }}>
                {virtualizer.getVirtualItems().map((vi) => (
                  <div
                    key={vi.index}
                    className="sp-row"
                    style={{ transform: `translateY(${vi.start}px)`, height: ROW_H }}
                  >
                    <span className="sp-ln">{vi.index + 1}</span>
                    <code className="sp-code">{preview.lines[vi.index] ?? ""}</code>
                  </div>
                ))}
              </div>
              {lineCount === 0 && <div className="sp-empty">（空文件）</div>}
            </div>
          </div>
        ) : (
          <div className="sp-card-wrap">
            <div className="sp-card">
              <div className={`sp-card-icon sp-card-icon-${kind}`}>
                <TriangleAlert size={22} />
              </div>
              <h2>
                {kind === "binary"
                  ? "二进制文件，暂不支持内容预览"
                  : "文件过大，暂不加载内容预览"}
              </h2>
              <p>
                {kind === "binary"
                  ? "该文件被识别为二进制（如可执行文件、图片、压缩包），仅展示文件元信息。"
                  : `文件大小 ${formatSize(meta.size)}，超过单栏预览上限 2 MB；可返回目录后使用外部工具打开查看。`}
              </p>
              <dl className="sp-card-meta">
                <div>
                  <dt>路径</dt>
                  <dd title={meta.path}>{meta.path}</dd>
                </div>
                <div>
                  <dt>大小</dt>
                  <dd>{formatSize(meta.size)}</dd>
                </div>
                <div>
                  <dt>编码</dt>
                  <dd>{meta.encoding}</dd>
                </div>
              </dl>
            </div>
          </div>
        )}
      </div>

      <footer className="cmp-status">
        <span>PairScope 对镜 · 本地对比，不上传任何内容</span>
        <span>
          {sideLabel} ·{" "}
          {kind === "text"
            ? `共 ${preview.totalLines} 行 · ${meta.encoding} · ${meta.newline}`
            : kind === "binary"
              ? "二进制文件 · 仅展示元信息"
              : "超过 2 MB · 仅展示元信息"}
        </span>
      </footer>
    </div>
  );
}
