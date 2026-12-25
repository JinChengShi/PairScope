import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Pencil,
  RefreshCw,
  Undo2,
  X,
} from "lucide-react";
import logoLight from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-light.svg";
import logoDark from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-dark.svg";
import { useFileDrop } from "../hooks/useFileDrop";
import { confirmAction, copyHunk, fileUndoLatest, readFileForEdit, saveFileText, undoFileChange } from "../lib/backend";
import { exportFileReport } from "../lib/report";
import type { CompareSummary, EditableFile, FileMeta, FileUndoInfo } from "../lib/types";
import { useCompareStore } from "../store/compare";
import { BinaryHexView } from "./BinaryHexView";
import { DiffGrid } from "./DiffGrid";
import { ThemeToggle } from "./ThemeToggle";

interface EditSideState {
  path: string;
  name: string;
  encoding: string;
  newline: string;
  original: string;
  text: string;
  ready: boolean;
  error: string | null;
}

interface InlineEditState {
  left: EditSideState;
  right: EditSideState;
  loading: boolean;
  saving: boolean;
  error: string | null;
}

function blankEditSide(meta: FileMeta): EditSideState {
  return {
    path: meta.path,
    name: meta.name,
    encoding: meta.encoding,
    newline: meta.newline,
    original: "",
    text: "",
    ready: false,
    error: null,
  };
}

function errText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return "发生未知错误";
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function FileHead({
  side,
  meta,
  disabled,
  onEdit,
  onOverwrite,
}: {
  side: "左" | "右";
  meta: FileMeta;
  disabled: boolean;
  onEdit: () => void;
  onOverwrite: () => void;
}) {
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
        <span className="cmp-file-actions">
          <button
            type="button"
            className="ps-btn ps-btn-sm"
            onClick={onEdit}
            disabled={disabled || meta.isBinary}
            title={meta.isBinary ? "二进制文件不支持内置编辑" : `编辑${side}侧文件内容`}
          >
            <Pencil size={12} /> 编辑
          </button>
          <button
            type="button"
            className="ps-btn ps-btn-sm"
            onClick={onOverwrite}
            disabled={disabled}
            title={`用${side}侧文件覆盖${side === "左" ? "右" : "左"}侧文件`}
          >
            <Copy size={12} /> {side === "左" ? "覆盖到右侧" : "覆盖到左侧"}
          </button>
        </span>
      </div>
      <div className="cmp-file-path" title={meta.path}>
        {meta.path}
      </div>
    </div>
  );
}

/** 比较窗口内的就地编辑窗格：行号栏 + 文本域（与 Beyond Compare 类似，直接在左右窗格中修改）。 */
function InlineEditPane({
  side,
  state,
  disabled,
  onChange,
}: {
  side: "left" | "right";
  state: EditSideState;
  disabled: boolean;
  onChange: (text: string) => void;
}) {
  const gutterRef = useRef<HTMLPreElement>(null);
  const dirty = state.ready && state.text !== state.original;
  const lineNumbers = useMemo(() => {
    if (!state.ready) return "";
    let count = 1;
    for (let i = 0; i < state.text.length; i += 1) {
      if (state.text.charCodeAt(i) === 10) count += 1;
    }
    const arr = new Array<number>(count);
    for (let i = 0; i < count; i += 1) arr[i] = i + 1;
    return arr.join("\n");
  }, [state.ready, state.text]);

  return (
    <div className={`ie-pane ie-pane-${side}`}>
      <div className="ie-pane-head">
        <span className="cmp-side-badge">{side === "left" ? "左" : "右"}</span>
        <strong title={state.name}>{state.name}</strong>
        <span className="ie-pane-meta">
          {state.ready ? `${state.encoding} · ${state.newline}` : ""}
          {dirty ? " · 已修改" : state.ready ? " · 未修改" : ""}
        </span>
      </div>
      {state.ready ? (
        <div className="ie-body">
          <pre className="ie-gutter" ref={gutterRef} aria-hidden="true">
            {lineNumbers}
          </pre>
          <textarea
            className="ie-textarea"
            value={state.text}
            onChange={(e) => onChange(e.target.value)}
            onScroll={(e) => {
              if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }}
            onKeyDown={(e) => {
              if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                const el = e.currentTarget;
                const start = el.selectionStart;
                const end = el.selectionEnd;
                onChange(el.value.slice(0, start) + "\t" + el.value.slice(end));
                requestAnimationFrame(() => {
                  el.selectionStart = start + 1;
                  el.selectionEnd = start + 1;
                });
              }
            }}
            spellCheck={false}
            wrap="off"
            disabled={disabled}
          />
        </div>
      ) : (
        <div className="ie-empty">{state.error ?? "正在读取文件…"}</div>
      )}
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
  const ignoreCase = useCompareStore((s) => s.ignoreCase);
  const setIgnoreCase = useCompareStore((s) => s.setIgnoreCase);
  const setHunk = useCompareStore((s) => s.setHunk);
  const toggleFold = useCompareStore((s) => s.toggleFold);
  const viewVersion = useCompareStore((s) => s.viewVersion);
  const dropPaths = useCompareStore((s) => s.dropPaths);
  const dirResult = useCompareStore((s) => s.dirResult);
  const backToDir = useCompareStore((s) => s.backToDir);
  const retry = useCompareStore((s) => s.retry);
  const overwriteFiles = useCompareStore((s) => s.overwriteFiles);
  const { isDragging, hoverSide } = useFileDrop((paths, side) => void dropPaths(paths, side));
  const [editor, setEditor] = useState<InlineEditState | null>(null);
  const [hunkBusy, setHunkBusy] = useState(false);
  const [hunkError, setHunkError] = useState<string | null>(null);
  const [undoInfo, setUndoInfo] = useState<FileUndoInfo | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const editorSeq = useRef(0);

  const handleExportReport = async () => {
    if (reportBusy) return;
    setReportBusy(true);
    try {
      const path = await exportFileReport(summary, { ignoreWhitespace, ignoreCase });
      if (path) window.alert(`文件对比报告已导出：\n${path}`);
    } catch (err) {
      setHunkError(errText(err));
    } finally {
      setReportBusy(false);
    }
  };

  const refreshUndoInfo = async () => {
    try {
      setUndoInfo(await fileUndoLatest());
    } catch {
      setUndoInfo(null);
    }
  };

  useEffect(() => {
    void refreshUndoInfo();
  }, [summary.diffId]);

  const handleUndoFile = async () => {
    if (!undoInfo) return;
    const ok = await confirmAction(
      `撤销上次文件修改？\n\n${undoInfo.description}\n${undoInfo.targetPath}\n\n${
        undoInfo.hadBackup ? "文件将恢复为修改前的内容。" : "本次新建的文件将被移除。"
      }`,
      "撤销文件修改",
    );
    if (!ok) return;
    setHunkError(null);
    try {
      await undoFileChange();
      await retry();
      await refreshUndoInfo();
    } catch (err) {
      setHunkError(errText(err));
    }
  };

  const leftDirty = Boolean(editor?.left.ready && editor.left.text !== editor.left.original);
  const rightDirty = Boolean(editor?.right.ready && editor.right.text !== editor.right.original);
  const editorDirty = leftDirty || rightDirty;

  const openEditor = async () => {
    if (phase === "loading") return;
    const leftMeta = summary.left;
    const rightMeta = summary.right;
    const seq = editorSeq.current + 1;
    editorSeq.current = seq;
    setEditor({
      left: blankEditSide(leftMeta),
      right: blankEditSide(rightMeta),
      loading: true,
      saving: false,
      error: null,
    });
    const [leftRes, rightRes] = await Promise.allSettled([
      readFileForEdit(leftMeta.path),
      readFileForEdit(rightMeta.path),
    ]);
    if (editorSeq.current !== seq) return;
    const apply = (base: EditSideState, res: PromiseSettledResult<EditableFile>): EditSideState =>
      res.status === "fulfilled"
        ? {
            ...base,
            path: res.value.path,
            encoding: res.value.encoding,
            newline: res.value.newline,
            original: res.value.text,
            text: res.value.text,
            ready: true,
            error: null,
          }
        : { ...base, error: errText(res.reason) };
    setEditor((cur) => {
      if (!cur) return cur;
      return {
        ...cur,
        left: apply(cur.left, leftRes),
        right: apply(cur.right, rightRes),
        loading: false,
      };
    });
  };

  const updateSideText = (side: "left" | "right", text: string) => {
    setEditor((cur) => {
      if (!cur) return cur;
      return side === "left"
        ? { ...cur, left: { ...cur.left, text } }
        : { ...cur, right: { ...cur.right, text } };
    });
  };

  const cancelEditor = async () => {
    if (!editor) return;
    if (editorDirty) {
      const ok = await confirmAction("放弃未保存的修改？", "取消编辑");
      if (!ok) return;
    }
    editorSeq.current += 1;
    setEditor(null);
  };

  const saveEditor = async () => {
    if (!editor || editor.saving || editor.loading) return;
    const current = editor;
    if (!leftDirty && !rightDirty) {
      setEditor(null);
      return;
    }
    setEditor({ ...current, saving: true, error: null });
    try {
      if (current.left.ready && current.left.text !== current.left.original) {
        await saveFileText(current.left.path, current.left.text, current.left.encoding, current.left.newline);
      }
      if (current.right.ready && current.right.text !== current.right.original) {
        await saveFileText(current.right.path, current.right.text, current.right.encoding, current.right.newline);
      }
      editorSeq.current += 1;
      setEditor(null);
      await retry();
      await refreshUndoInfo();
    } catch (err) {
      setEditor((cur) => (cur ? { ...cur, saving: false, error: errText(err) } : cur));
    }
  };

  const handleOverwrite = async (side: "left" | "right") => {
    const src = side === "left" ? summary.left : summary.right;
    const dst = side === "left" ? summary.right : summary.left;
    const srcLabel = side === "left" ? "左侧" : "右侧";
    const dstLabel = side === "left" ? "右侧" : "左侧";
    const ok = await confirmAction(
      `确定用${srcLabel}文件覆盖${dstLabel}文件吗？\n\n源：${src.path}\n目标：${dst.path}\n\n覆盖前会自动备份原文件，可通过「撤销修改」恢复。`,
      "覆盖文件",
    );
    if (ok) {
      await overwriteFiles(src.path, dst.path);
      await refreshUndoInfo();
    }
  };

  const copyCurrentHunk = async (side: "left" | "right") => {
    if (
      hunkBusy ||
      currentHunk < 0 ||
      currentHunk >= summary.hunks.length ||
      summary.left.isBinary ||
      summary.right.isBinary ||
      phase === "loading"
    ) {
      return;
    }
    const dst = side === "left" ? summary.right : summary.left;
    setHunkBusy(true);
    setHunkError(null);
    try {
      await copyHunk(
        summary.diffId,
        currentHunk,
        side === "left" ? "left_to_right" : "right_to_left",
        dst.path,
      );
      await retry();
      await refreshUndoInfo();
    } catch (err) {
      setHunkError(errText(err));
    } finally {
      setHunkBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editor) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void saveEditor();
        } else if (e.key === "Escape") {
          e.preventDefault();
          void cancelEditor();
        }
        return;
      }
      if (e.key === "F7") {
        e.preventDefault();
        if (e.shiftKey) prevHunk();
        else nextHunk();
      } else if (e.key === "F5") {
        e.preventDefault();
        if (phase !== "loading") void retry();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const { left, right, stats, hunks, binary, totalRows } = summary;
  const hunkTotal = hunks.length;
  const canPrev = hunkTotal > 0 && currentHunk > 0;
  const canNext = hunkTotal > 0 && currentHunk < hunkTotal - 1;
  const identical = !binary && hunkTotal === 0;
  const canHunkCopy = currentHunk >= 0 && currentHunk < hunkTotal && !binary && phase !== "loading" && !hunkBusy;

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
          {editor ? (
            <>
              <ThemeToggle />
              <button
                type="button"
                className="ps-btn ps-btn-sm"
                onClick={() => void cancelEditor()}
                disabled={editor.saving}
                title="放弃修改并退出编辑 (Esc)"
              >
                <X size={13} /> 取消编辑
              </button>
              <button
                type="button"
                className="ps-btn ps-btn-sm ps-btn-primary"
                onClick={() => void saveEditor()}
                disabled={editor.loading || editor.saving || !editorDirty}
                title="保存修改并重新对比 (Ctrl+S)"
              >
                {editor.saving ? "保存中…" : "保存并重新对比"}
              </button>
            </>
          ) : (
            <>
              {dirResult && (
                <button type="button" className="ps-btn ps-btn-sm ps-btn-back" onClick={backToDir} title="返回目录对比">
                  <FolderOpen size={13} /> 返回目录
                </button>
              )}
              <ThemeToggle />
              <button
                type="button"
                className="ps-btn ps-btn-sm"
                onClick={() => void handleExportReport()}
                disabled={reportBusy || phase === "loading"}
                title="把当前文件对比结果导出为 HTML 报告"
              >
                <Download size={13} /> {reportBusy ? "导出中…" : "导出报告"}
              </button>
              {undoInfo && (
                <button
                  type="button"
                  className="ps-btn ps-btn-sm"
                  onClick={() => void handleUndoFile()}
                  title={`撤销上次文件修改：${undoInfo.description} · ${undoInfo.targetPath}`}
                >
                  <Undo2 size={13} /> 撤销修改
                </button>
              )}
              <button
                type="button"
                className="ps-btn ps-btn-sm"
                onClick={() => void retry()}
                disabled={phase === "loading"}
                title="重新读取两侧文件并对比 (F5)"
              >
                <RefreshCw size={13} /> 重新加载
              </button>
              <button type="button" className="ps-btn ps-btn-sm" onClick={() => void swap()} title="交换左右两侧并重新对比">
                <ArrowLeftRight size={13} /> 交换左右
              </button>
              <button type="button" className="ps-btn ps-btn-sm" onClick={reset} title="返回开始页重新选择文件">
                <X size={13} /> 重新选择
              </button>
            </>
          )}
        </div>
      </header>

      <div className="cmp-head">
        <FileHead
          side="左"
          meta={left}
          disabled={phase === "loading" || Boolean(editor)}
          onEdit={() => void openEditor()}
          onOverwrite={() => void handleOverwrite("left")}
        />
        <div className="cmp-head-gutter">差异</div>
        <FileHead
          side="右"
          meta={right}
          disabled={phase === "loading" || Boolean(editor)}
          onEdit={() => void openEditor()}
          onOverwrite={() => void handleOverwrite("right")}
        />
      </div>

      {editor ? (
        <div className="cmp-toolbar ie-toolbar">
          <div className="cmp-toolbar-left">
            <span className="ie-hint">
              {editor.loading
                ? "正在读取两侧文件…"
                : "编辑模式：直接在左右窗格中修改文本，Tab 缩进，Ctrl+S 保存并重新对比，Esc 取消"}
            </span>
          </div>
          <div className="ie-toolbar-right">
            {editorDirty && <span className="ie-dirty">● 有未保存修改</span>}
          </div>
        </div>
      ) : (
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
            <button
              type="button"
              role="switch"
              aria-checked={ignoreCase}
              className={`cmp-toggle${ignoreCase ? " is-on" : ""}`}
              disabled={binary || phase === "loading"}
              onClick={() => void setIgnoreCase(!ignoreCase)}
              title="比较时忽略英文字母大小写差异"
            >
              <span className="cmp-toggle-track">
                <span className="cmp-toggle-thumb" />
              </span>
              忽略大小写
            </button>
            {!binary && hunkTotal > 0 && (
              <>
                <button
                  type="button"
                  className="ps-btn ps-btn-sm"
                  onClick={() => void copyCurrentHunk("left")}
                  disabled={!canHunkCopy}
                  title="把当前差异块替换为左侧内容（写入右侧文件）"
                >
                  <ArrowRight size={13} /> 本处复制到右侧
                </button>
                <button
                  type="button"
                  className="ps-btn ps-btn-sm"
                  onClick={() => void copyCurrentHunk("right")}
                  disabled={!canHunkCopy}
                  title="把当前差异块替换为右侧内容（写入左侧文件）"
                >
                  <ArrowLeft size={13} /> 本处复制到左侧
                </button>
              </>
            )}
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
      )}

      {hunkError && (
        <div className="ps-alert dir-alert" role="alert">
          <AlertCircle size={15} />
          <span>{hunkError}</span>
        </div>
      )}

      <div className="cmp-body">
        {editor ? (
          <div className="ie-wrap">
            {editor.error && (
              <div className="ps-alert ie-alert" role="alert">
                <AlertCircle size={15} />
                <span>{editor.error}</span>
              </div>
            )}
            <div className="ie-panes">
              <InlineEditPane
                side="left"
                state={editor.left}
                disabled={editor.saving}
                onChange={(text) => updateSideText("left", text)}
              />
              <div className="ie-divider" />
              <InlineEditPane
                side="right"
                state={editor.right}
                disabled={editor.saving}
                onChange={(text) => updateSideText("right", text)}
              />
            </div>
          </div>
        ) : (
          <>
            {identical && (
              <div className="cmp-identical">
                <CheckCircle2 size={14} /> 两份内容完全一致（{totalRows} 行）
              </div>
            )}
            {binary ? (
              <BinaryHexView
                leftPath={left.path}
                rightPath={right.path}
                leftSize={left.size}
                rightSize={right.size}
              />
            ) : (
              <div className="cmp-grid">
                <DiffGrid
                  key={`${summary.diffId}-${viewVersion}`}
                  summary={summary}
                  currentHunk={currentHunk}
                  onToggleFold={(foldId, expanded) => void toggleFold(foldId, expanded)}
                />
                {hunkTotal > 0 && (
                  <div className="cmp-minimap" aria-label="差异总览">
                    {hunks.map((h, index) => (
                      <button
                        key={index}
                        type="button"
                        className={`cmp-minimap-mark${index === currentHunk ? " is-current" : ""}`}
                        style={{
                          top: `${(h.start / Math.max(1, totalRows)) * 100}%`,
                          height: `${Math.max(
                            0.8,
                            ((h.end - h.start + 1) / Math.max(1, totalRows)) * 100,
                          )}%`,
                        }}
                        onClick={() => setHunk(index)}
                        title={`跳转到第 ${index + 1} 处差异`}
                        aria-label={`跳转到第 ${index + 1} 处差异`}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <footer className="cmp-status">
        <span>PairScope 对镜 · 本地对比，不上传任何内容</span>
        <span>
          {editor
            ? `编辑模式${leftDirty ? " · 左侧已修改" : ""}${rightDirty ? " · 右侧已修改" : ""} · 保存后自动重新对比`
            : binary
              ? "二进制十六进制对比 · 每行 16 字节 · 差异字节高亮 · 可跳转上一处/下一处差异"
              : `共 ${totalRows} 行${ignoreWhitespace ? " · 忽略空白：开" : ""}${ignoreCase ? " · 忽略大小写：开" : ""} · F7 / Shift+F7 跳转差异 · 右侧总览条可点击跳转 · 可将当前差异块复制到另一侧`}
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
