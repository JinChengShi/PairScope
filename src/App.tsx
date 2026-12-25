import { useState } from "react";
import { ArrowLeftRight, FileText, FolderOpen } from "lucide-react";
import logoLight from "../brand/02-logo/horizontal/pairscope-logo-a-horizontal-light.svg";

type Picked = { label: string; path: string | null };

function PaneCard({
  side,
  title,
  hint,
  picked,
  onPick,
}: {
  side: "左" | "右";
  title: string;
  hint: string;
  picked: Picked;
  onPick: () => void;
}) {
  return (
    <section className="ps-pane">
      <div className="ps-pane-label">
        <span>{side}</span>
        {title}
      </div>
      <h2>{picked.path ?? hint}</h2>
      <p>
        {picked.path
          ? `已选择：${picked.label}`
          : "支持文件与文件夹；将对象拖入窗口，或点击下方按钮选择。对比在本地完成，不上传任何内容。"}
      </p>
      <div className="ps-actions">
        <button type="button" className="ps-btn" onClick={onPick}>
          <FileText size={14} /> 选择文件
        </button>
        <button type="button" className="ps-btn" onClick={onPick}>
          <FolderOpen size={14} /> 选择文件夹
        </button>
      </div>
    </section>
  );
}

export default function App() {
  const [left, setLeft] = useState<Picked>({ label: "", path: null });
  const [right, setRight] = useState<Picked>({ label: "", path: null });

  const pick = (setter: (p: Picked) => void) => {
    // M1 接入 @tauri-apps/plugin-dialog 的 open()，浏览器预览阶段使用占位路径
    const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!inTauri) {
      setter({ label: "浏览器预览", path: null });
      return;
    }
    setter({ label: "等待接入 dialog 插件", path: null });
  };

  return (
    <div className="ps-start">
      <header className="ps-top">
        <img src={logoLight} alt="PairScope 对镜" />
        <span className="ps-version">v0.1.0 · M0</span>
      </header>

      <main className="ps-main">
        <div>
          <div className="ps-kicker">PAIRSCOPE · 对镜</div>
          <h1 className="ps-title">两面镜子，照见每一处差异。</h1>
          <p className="ps-sub">
            文件与目录对比 · 差异高亮 · 一键同步。为开发者、运维与技术文档核对者打造的双栏差异检视工具。
          </p>
        </div>

        <div className="ps-pair">
          <PaneCard
            side="左"
            title="源 / 基准"
            hint="选择左侧文件或文件夹"
            picked={left}
            onPick={() => pick(setLeft)}
          />
          <div className="ps-gutter" aria-hidden="true">
            <ArrowLeftRight size={18} />
          </div>
          <PaneCard
            side="右"
            title="目标 / 备份"
            hint="选择右侧文件或文件夹"
            picked={right}
            onPick={() => pick(setRight)}
          />
        </div>

        <div className="ps-status">
          <span className="ps-dot" />
          <span>
            <b>M0 工程骨架</b>：界面外壳已接入设计令牌，核心对比与同步逻辑位于 Rust crates（运行{" "}
            <code>cargo run -p ps-cli -- spike</code> 验证）。
          </span>
        </div>
      </main>

      <footer className="ps-foot">
        <span>PairScope 对镜 · 开源免费（MIT）· 本地优先</span>
        <span>M0 scaffold · 2026</span>
      </footer>
    </div>
  );
}
