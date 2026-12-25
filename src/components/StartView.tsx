import { AlertCircle, FileText, FolderOpen, Loader2, RotateCcw, Sparkles } from "lucide-react";
import logoLight from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-light.svg";
import logoDark from "../../brand/02-logo/horizontal/pairscope-logo-a-horizontal-dark.svg";
import { useFileDrop } from "../hooks/useFileDrop";
import { isTauri } from "../lib/backend";
import { useCompareStore, type Side, type TargetKind } from "../store/compare";
import { ThemeToggle } from "./ThemeToggle";

function PaneCard({
  side,
  title,
  hint,
  pickedPath,
  pickedKind,
  disabled,
  dropActive,
  onPick,
}: {
  side: Side;
  title: string;
  hint: string;
  pickedPath: string;
  pickedKind: TargetKind | null;
  disabled: boolean;
  dropActive: boolean;
  onPick: (kind: TargetKind) => void;
}) {
  const hasPath = pickedPath.length > 0;
  const isDir = pickedKind === "directory";
  return (
    <section
      className={`ps-pane${hasPath ? " has-path" : ""}${dropActive ? " is-drop-active" : ""}`}
      data-drop-side={side}
    >
      <div className="ps-pane-label">
        <span>{side === "left" ? "左" : "右"}</span>
        {title}
        {hasPath && isDir && <em className="ps-pane-kind">文件夹</em>}
      </div>
      <h2 className={hasPath ? "ps-pane-path" : undefined} title={pickedPath || undefined}>
        {hasPath ? pickedPath : hint}
      </h2>
      <p>
        {hasPath
          ? isDir
            ? "已选择文件夹，将进行目录对比。选择另一侧文件夹后将自动开始。"
            : "已选择文件。选择另一侧文件后将自动开始对比，也可拖入新文件替换。"
          : "支持文件对比与文件夹对比；把文件或文件夹拖到此区域即可打开，同时拖入两个会自动分到左右两侧。对比在本地完成，不上传任何内容。"}
      </p>
      <div className="ps-actions">
        <button
          type="button"
          className={`ps-btn${!hasPath || !isDir ? " ps-btn-primary" : ""}`}
          onClick={() => onPick("file")}
          disabled={disabled}
        >
          <FileText size={14} /> 选择文件
        </button>
        <button
          type="button"
          className={`ps-btn${hasPath && isDir ? " ps-btn-primary" : ""}`}
          onClick={() => onPick("directory")}
          disabled={disabled}
          title="选择文件夹进行目录对比"
        >
          <FolderOpen size={14} /> 选择文件夹
        </button>
      </div>
    </section>
  );
}

export function StartView() {
  const phase = useCompareStore((s) => s.phase);
  const mode = useCompareStore((s) => s.mode);
  const leftPath = useCompareStore((s) => s.leftPath);
  const rightPath = useCompareStore((s) => s.rightPath);
  const leftKind = useCompareStore((s) => s.leftKind);
  const rightKind = useCompareStore((s) => s.rightKind);
  const error = useCompareStore((s) => s.error);
  const theme = useCompareStore((s) => s.theme);
  const pick = useCompareStore((s) => s.pick);
  const dropPaths = useCompareStore((s) => s.dropPaths);
  const loadDemo = useCompareStore((s) => s.loadDemo);
  const loadDemoDir = useCompareStore((s) => s.loadDemoDir);
  const retry = useCompareStore((s) => s.retry);
  const scanProgress = useCompareStore((s) => s.scanProgress);
  const cancelScan = useCompareStore((s) => s.cancelScan);
  const { isDragging, hoverSide } = useFileDrop((paths, side) => void dropPaths(paths, side));

  const loading = phase === "loading";
  const browserPreview = !isTauri();
  const dropBanner = isDragging
    ? hoverSide === "left"
      ? "释放以设置左侧"
      : hoverSide === "right"
        ? "释放以设置右侧"
        : "释放文件或文件夹：拖到左侧或右侧区域，或同时拖入两个"
    : null;

  return (
    <div className="ps-start">
      {dropBanner && <div className="ps-drop-banner">{dropBanner}</div>}
      <header className="ps-top">
        <img src={theme === "dark" ? logoDark : logoLight} alt="PairScope 对镜" />
        <div className="ps-top-right">
          <span className="ps-version">v0.1.0 · M2</span>
          <ThemeToggle />
        </div>
      </header>

      <main className="ps-main">
        <div>
          <div className="ps-kicker">PAIRSCOPE · 对镜</div>
          <h1 className="ps-title">两面镜子，照见每一处差异。</h1>
          <p className="ps-sub">
            文件与目录对比 · 差异高亮 · 一键同步。为开发者、运维与技术文档核对者打造的双栏差异检视工具。
          </p>
        </div>

        {phase === "error" && error && (
          <div className="ps-alert" role="alert">
            <AlertCircle size={15} />
            <span>{error}</span>
            <button type="button" className="ps-btn ps-btn-sm" onClick={() => void retry()}>
              <RotateCcw size={13} /> 重试
            </button>
          </div>
        )}

        <div className="ps-pair">
          <PaneCard
            side="left"
            title="源 / 基准"
            hint="选择左侧文件或文件夹"
            pickedPath={leftPath}
            pickedKind={leftKind}
            disabled={loading}
            dropActive={isDragging && hoverSide === "left"}
            onPick={(kind) => void pick("left", kind)}
          />
          <div className="ps-gutter" aria-hidden="true">
            <span className="ps-gutter-line" />
            <span className="ps-gutter-diamond" />
            <span className="ps-gutter-line" />
          </div>
          <PaneCard
            side="right"
            title="目标 / 备份"
            hint="选择右侧文件或文件夹"
            pickedPath={rightPath}
            pickedKind={rightKind}
            disabled={loading}
            dropActive={isDragging && hoverSide === "right"}
            onPick={(kind) => void pick("right", kind)}
          />
        </div>

        {browserPreview && (
          <div className="ps-demo-row">
            <button type="button" className="ps-btn ps-demo-btn" onClick={() => void loadDemo()} disabled={loading}>
              <Sparkles size={14} /> 载入示例文件对比（浏览器预览）
            </button>
            <button
              type="button"
              className="ps-btn ps-demo-btn"
              onClick={() => void loadDemoDir()}
              disabled={loading}
            >
              <Sparkles size={14} /> 载入示例目录对比（浏览器预览）
            </button>
          </div>
        )}

        <div className="ps-status">
          {loading ? (
            <Loader2 size={14} className="ps-spin" />
          ) : browserPreview ? (
            <Sparkles size={14} />
          ) : (
            <span className="ps-dot" />
          )}
          <span>
            {loading ? (
              mode === "dir" ? (
                scanProgress
                  ? scanProgress.total > 0
                    ? `正在校验文件内容 ${scanProgress.processed} / ${scanProgress.total}…`
                    : `正在扫描目录… 已发现 ${scanProgress.processed} 项`
                  : "正在扫描目录…"
              ) : (
                "正在对比…"
              )
            ) : browserPreview ? (
              <>
                <b>浏览器预览</b>：点击「选择文件 / 选择文件夹」或拖入内容将载入示例，展示双栏差异视图与目录对比。
              </>
            ) : (
              <>
                <b>M2 · 目录对比</b>：文件对比（折叠相同行、忽略空白、拖拽打开）已接入；目录树对比、筛选与清单已开放。
              </>
            )}
          </span>
          {loading && mode === "dir" && (
            <button
              type="button"
              className="ps-btn ps-btn-sm ps-status-cancel"
              onClick={() => void cancelScan()}
            >
              取消扫描
            </button>
          )}
        </div>
      </main>

      <footer className="ps-foot">
        <span>PairScope 对镜 · 开源免费（MIT）· 本地优先</span>
        <span>M2 · 2026</span>
      </footer>
    </div>
  );
}
