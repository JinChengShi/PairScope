import { useEffect } from "react";
import { ArrowLeftRight, CheckCircle2, ChevronDown, ChevronUp, FileText, FileWarning, FolderOpen, X } from "lucide-react";
import logoLight from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-light.svg";
import logoDark from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-dark.svg";
import { useFileDrop } from "../hooks/useFileDrop";
import type { CompareSummary, FileMeta } from "../lib/types";
import { useCompareStore } from "../store/compare";
import { DiffGrid } from "./DiffGrid";
import { ThemeToggle } from "./ThemeToggle";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function FileHead({ side, meta }: { side: "左" | "右"; meta: FileMeta }) {
  const bits = [
    formatSize(meta.size),
    meta.isBinary ? "二进制" : meta.encoding,
    meta.newline !== "None" ? meta.newline : null,
    meta.isBinary ? null : `${meta.lineCount} 行`,
  ].filter((item): item is string => Boolean(item));
  return (
    <div className={`cmp-file cmp-file-${side === "左" ? "left" : "right"}`}>
      <div className="cmp-file-row">
        <span className="cmp-side-badge">{side}</span>
        <FileText size={14} />
        <strong className="cmp-file-name" title={meta.name}>
          {meta.name}
        </strong>
        <span className="cmp-file-meta">
          {bits.join(" · ")}
          {meta.hadErrors ? " · 编码可能有误" : ""}
        </span>
      </div>
      <div className="cmp-file-path" title={meta.path}>
        {meta.path}
      </div>
    </div>
  );
}

function BinaryCard({ summary }: { summary: CompareSummary }) {
  const sides: Array<["左" | "右", FileMeta]> = [
    ["左", summary.left],
    ["右", summary.right],
  ];
  return (
    <div className="cmp-binary">
      <div className="cmp-binary-card">
        <div className="cmp-binary-icon">
          <FileWarning size={22} />
        </div>
        <h2>二进制文件，暂不支持内容对比</h2>
        <p>已识别为二进制（如可执行文件、图片、压缩包）。当前仅展示两侧元信息，二进制结构化对比不在 MVP 范围内。</p>
        <div className="cmp-binary-grid">
          {sides.map(([side, meta]) => (
            <div key={side} className="cmp-binary-meta">
              <div className="cmp-binary-meta-head">
                <span className="cmp-side-badge">{side}</span>
                <strong title={meta.name}>{meta.name}</strong>
              </div>
              <dl>
                <div>
                  <dt>大小</dt>
                  <dd>{formatSize(meta.size)}</dd>
                </div>
                <div>
                  <dt>路径</dt>
                  <dd title={meta.path}>{meta.path}</dd>
                </div>
              </dl>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function CompareView() {
  const summary = useCompareStore((s) => s.summary) as CompareSummary;
  const phase = useCompareStore((s) => s.phase);
  const theme = useCompareStore((s) => s.theme);
  const currentHunk = useCompareStore((s) => s.currentHunk);
  const nextHunk = useCompareStore((s) => s.nextHunk);
  const prevHunk = useCompareStore((s) => s.prevHunk);
  const swap = useCompareStore((s) => s.swap);
  const reset = useCompareStore((s) => s.reset);
  const ignoreWhitespace = useCompareStore((s) => s.ignoreWhitespace);
  const setIgnoreWhitespace = useCompareStore((s) => s.setIgnoreWhitespace);
  const toggleFold = useCompareStore((s) => s.toggleFold);
  const viewVersion = useCompareStore((s) => s.viewVersion);
  const dropPaths = useCompareStore((s) => s.dropPaths);
  const dirResult = useCompareStore((s) => s.dirResult);
  const backToDir = useCompareStore((s) => s.backToDir);
  const { isDragging, hoverSide } = useFileDrop((paths, side) => void dropPaths(paths, side));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F7") {
        e.preventDefault();
        if (e.shiftKey) prevHunk();
        else nextHunk();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nextHunk, prevHunk]);

  const { left, right, stats, hunks, binary, totalRows } = summary;
  const hunkTotal = hunks.length;
  const canPrev = hunkTotal > 0 && currentHunk > 0;
  const canNext = hunkTotal > 0 && currentHunk < hunkTotal - 1;
  const identical = !binary && hunkTotal === 0;

  return (
    <div className="ps-compare">
      <header className="ps-top cmp-top">
        <div className="cmp-brand">
          <img src={theme === "dark" ? logoDark : logoLight} alt="PairScope 对镜" />
          <span className="cmp-divider" />
          <span className="cmp-mode">文件对比</span>
          {phase === "loading" && <span className="cmp-loading">对比中…</span>}
        </div>
        <div className="cmp-actions">
          {dirResult && (
            <button type="button" className="ps-btn ps-btn-sm ps-btn-back" onClick={backToDir} title="返回目录对比">
              <FolderOpen size={13} /> 返回目录
            </button>
          )}
          <ThemeToggle />
          <button type="button" className="ps-btn ps-btn-sm" onClick={() => void swap()} title="交换左右两侧并重新对比">
            <ArrowLeftRight size={13} /> 交换左右
          </button>
          <button type="button" className="ps-btn ps-btn-sm" onClick={reset} title="返回开始页重新选择文件">
            <X size={13} /> 重新选择
          </button>
        </div>
      </header>

      <div className="cmp-head">
        <FileHead side="左" meta={left} />
        <div className="cmp-head-gutter">差异</div>
        <FileHead side="右" meta={right} />
      </div>

      <div className="cmp-toolbar">
        <div className="cmp-toolbar-left">
          <div className="cmp-chips">
            {binary ? (
              <span className="cmp-chip">二进制文件</span>
            ) : (
              <>
                <span className="cmp-chip cmp-chip-add">
                  <i>+</i>
                  {stats.added} 新增
                </span>
                <span className="cmp-chip cmp-chip-del">
                  <i>−</i>
                  {stats.deleted} 删除
                </span>
                <span className="cmp-chip cmp-chip-mod">
                  <i>~</i>
                  {stats.modified} 修改
                </span>
                <span className="cmp-chip cmp-chip-same">
                  <i>=</i>
                  {stats.same} 相同
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={ignoreWhitespace}
            className={`cmp-toggle${ignoreWhitespace ? " is-on" : ""}`}
            disabled={binary || phase === "loading"}
            onClick={() => void setIgnoreWhitespace(!ignoreWhitespace)}
            title="忽略行首/行尾空白，并把连续空白视为一个空格"
          >
            <span className="cmp-toggle-track">
              <span className="cmp-toggle-thumb" />
            </span>
            忽略空白
          </button>
        </div>
        <div className="cmp-nav">
          <button
            type="button"
            className="ps-icon-btn"
            onClick={prevHunk}
            disabled={!canPrev}
            title="上一处差异 (Shift+F7)"
            aria-label="上一处差异"
          >
            <ChevronUp size={15} />
          </button>
          <span className="cmp-nav-count">{hunkTotal > 0 ? `${currentHunk + 1} / ${hunkTotal}` : "0 / 0"}</span>
          <button
            type="button"
            className="ps-icon-btn"
            onClick={nextHunk}
            disabled={!canNext}
            title="下一处差异 (F7)"
            aria-label="下一处差异"
          >
            <ChevronDown size={15} />
          </button>
        </div>
      </div>

      <div className="cmp-body">
        {identical && (
          <div className="cmp-identical">
            <CheckCircle2 size={14} /> 两份内容完全一致（{totalRows} 行）
          </div>
        )}
        {binary ? (
          <BinaryCard summary={summary} />
        ) : (
          <div className="cmp-grid">
            <DiffGrid
              key={`${summary.diffId}-${viewVersion}`}
              summary={summary}
              currentHunk={currentHunk}
              onToggleFold={(foldId, expanded) => void toggleFold(foldId, expanded)}
            />
          </div>
        )}
      </div>

      <footer className="cmp-status">
        <span>PairScope 对镜 · 本地对比，不上传任何内容</span>
        <span>
          {binary
            ? "二进制文件仅显示元信息"
            : `共 ${totalRows} 行${ignoreWhitespace ? " · 忽略空白：开" : ""} · F7 / Shift+F7 跳转差异 · 可拖入文件替换`}
        </span>
      </footer>

      {isDragging && (
        <div className="ps-drop-overlay">
          <div className={`ps-drop-zone${hoverSide === "left" ? " is-hover" : ""}`} data-drop-side="left">
            <strong>{hoverSide === "left" ? "释放以替换左侧文件" : "拖到左侧替换文件"}</strong>
            <span>同时拖入 2 个文件将替换左右两侧</span>
          </div>
          <div className={`ps-drop-zone${hoverSide === "right" ? " is-hover" : ""}`} data-drop-side="right">
            <strong>{hoverSide === "right" ? "释放以替换右侧文件" : "拖到右侧替换文件"}</strong>
            <span>同时拖入 2 个文件将替换左右两侧</span>
          </div>
        </div>
      )}
    </div>
  );
}
