import { pickSavePath, writeReport } from "./backend";
import type { CompareSummary, DirEntryStatus, DirScanResult } from "./types";

const STATUS_LABEL: Record<DirEntryStatus, string> = {
  left_only: "仅左侧",
  right_only: "仅右侧",
  modified: "已修改",
  same: "相同",
};

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtSize(bytes: number | null): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fmtTime(secs: number | null): string {
  if (secs == null) return "—";
  return new Date(secs * 1000).toLocaleString();
}

const REPORT_STYLE = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 28px; background: #f6f7f9; color: #1f2328; font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; font-size: 13px; }
.wrap { max-width: 1180px; margin: 0 auto; background: #fff; border: 1px solid #e3e6ea; border-radius: 10px; padding: 24px 28px; }
h1 { margin: 0 0 4px; font-size: 20px; }
h2 { margin: 22px 0 8px; font-size: 14px; }
.meta { color: #6b7280; font-size: 12px; margin: 2px 0; word-break: break-all; }
.stats { display: flex; flex-wrap: wrap; gap: 10px; margin: 14px 0 4px; }
.stat { padding: 6px 12px; border-radius: 8px; background: #f3f4f6; font-size: 12px; }
.stat b { font-size: 15px; margin-left: 4px; }
.stat.added { background: #e6f7f2; color: #0f766e; }
.stat.deleted { background: #fdeeee; color: #be3a3a; }
.stat.modified { background: #fff4e5; color: #b45309; }
table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 12px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #eceff3; vertical-align: top; word-break: break-all; }
th { background: #f8f9fb; color: #4b5563; font-weight: 600; white-space: nowrap; }
td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.badge { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11px; white-space: nowrap; }
.badge.left_only { background: #e6f7f2; color: #0f766e; }
.badge.right_only { background: #fdeeee; color: #be3a3a; }
.badge.modified { background: #fff4e5; color: #b45309; }
.badge.same { background: #f1f2f4; color: #6b7280; }
.mono { font-family: ui-monospace, Consolas, monospace; }
.note { margin-top: 14px; color: #6b7280; font-size: 12px; }
@media (prefers-color-scheme: dark) {
  body { background: #111318; color: #e6e8ec; }
  .wrap { background: #1a1d24; border-color: #2a2f3a; }
  th { background: #20242d; color: #aab2c0; }
  th, td { border-color: #2a2f3a; }
  .meta, .note { color: #9aa3b2; }
  .stat { background: #232833; }
  .badge.same { background: #232833; color: #9aa3b2; }
}
`;

async function exportReport(defaultName: string, title: string, bodyHtml: string): Promise<string | null> {
  const path = await pickSavePath(defaultName, "HTML 报告", "html");
  if (!path) return null;
  const doc = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${esc(title)}</title><style>${REPORT_STYLE}</style></head>
<body><div class="wrap">${bodyHtml}</div></body>
</html>`;
  await writeReport(path, doc);
  return path;
}

/** 导出目录对比报告（HTML）。 */
export async function exportDirReport(
  leftRoot: string,
  rightRoot: string,
  result: DirScanResult,
): Promise<string | null> {
  const stats = result.stats;
  const rows = result.entries
    .map((node) => {
      const type = node.kind === "directory" ? "目录" : node.kind === "symlink" ? "符号链接" : "文件";
      return `<tr>
        <td><span class="badge ${node.status}">${STATUS_LABEL[node.status] ?? node.status}</span></td>
        <td class="mono">${esc(node.relPath)}</td>
        <td>${type}</td>
        <td class="num">${fmtSize(node.leftSize)}</td>
        <td class="num">${fmtSize(node.rightSize)}</td>
        <td class="num">${esc(fmtTime(node.leftMtimeSecs))}</td>
        <td class="num">${esc(fmtTime(node.rightMtimeSecs))}</td>
      </tr>`;
    })
    .join("\n");
  const warnings = result.warnings.length
    ? `<h2>扫描警告</h2><ul>${result.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`
    : "";
  const body = `<h1>PairScope 对镜 · 目录对比报告</h1>
    <p class="meta">生成时间：${esc(new Date().toLocaleString())}</p>
    <p class="meta">左侧路径：${esc(leftRoot)}</p>
    <p class="meta">右侧路径：${esc(rightRoot)}</p>
    <div class="stats">
      <span class="stat">总数<b>${stats.total}</b></span>
      <span class="stat added">仅左侧<b>${stats.added}</b></span>
      <span class="stat deleted">仅右侧<b>${stats.deleted}</b></span>
      <span class="stat modified">已修改<b>${stats.modified}</b></span>
      <span class="stat">相同<b>${stats.same}</b></span>
      <span class="stat">已忽略<b>${stats.ignored}</b></span>
    </div>
    <table>
      <thead><tr><th>状态</th><th>相对路径</th><th>类型</th><th style="text-align:right">左侧大小</th><th style="text-align:right">右侧大小</th><th style="text-align:right">左侧修改时间</th><th style="text-align:right">右侧修改时间</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${warnings}
    <p class="note">本报告由 PairScope 对镜生成，仅反映导出时刻的对比结果。</p>`;
  const stamp = new Date().toISOString().slice(0, 10);
  return exportReport(`PairScope-目录对比报告-${stamp}.html`, "PairScope 目录对比报告", body);
}

/** 导出文件对比报告（HTML）。 */
export async function exportFileReport(
  summary: CompareSummary,
  options: { ignoreWhitespace: boolean; ignoreCase: boolean },
): Promise<string | null> {
  const { left, right, stats, hunks, totalRows, binary } = summary;
  const hunkRows = hunks
    .map(
      (hunk, index) => `<tr>
        <td class="num">${index + 1}</td>
        <td class="num">${hunk.start + 1} – ${hunk.end + 1}</td>
        <td class="num">${hunk.added}</td>
        <td class="num">${hunk.deleted}</td>
        <td class="num">${hunk.modified}</td>
      </tr>`,
    )
    .join("\n");
  const resultNote = binary
    ? "二进制文件，采用十六进制字节对比。"
    : hunks.length === 0
      ? "两个文本文件内容一致（在当前比较规则下无差异）。"
      : `共 ${totalRows} 行，发现 ${hunks.length} 处差异块。`;
  const body = `<h1>PairScope 对镜 · 文件对比报告</h1>
    <p class="meta">生成时间：${esc(new Date().toLocaleString())}</p>
    <p class="meta">比较规则：忽略空白 ${options.ignoreWhitespace ? "开" : "关"} · 忽略大小写 ${options.ignoreCase ? "开" : "关"}</p>
    <h2>文件信息</h2>
    <table>
      <thead><tr><th>项目</th><th>左侧</th><th>右侧</th></tr></thead>
      <tbody>
        <tr><td>文件名</td><td>${esc(left.name)}</td><td>${esc(right.name)}</td></tr>
        <tr><td>路径</td><td class="mono">${esc(left.path)}</td><td class="mono">${esc(right.path)}</td></tr>
        <tr><td>大小</td><td class="num">${fmtSize(left.size)}</td><td class="num">${fmtSize(right.size)}</td></tr>
        <tr><td>编码</td><td>${esc(left.encoding ?? "—")}</td><td>${esc(right.encoding ?? "—")}</td></tr>
        <tr><td>换行风格</td><td>${esc(left.newline ?? "—")}</td><td>${esc(right.newline ?? "—")}</td></tr>
        <tr><td>行数</td><td class="num">${left.lineCount}</td><td class="num">${right.lineCount}</td></tr>
        <tr><td>修改时间</td><td>${esc(fmtTime(left.modifiedUnix))}</td><td>${esc(fmtTime(right.modifiedUnix))}</td></tr>
      </tbody>
    </table>
    <h2>对比结论</h2>
    <p class="meta">${esc(resultNote)}</p>
    <div class="stats">
      <span class="stat">相同<b>${stats.same}</b></span>
      <span class="stat deleted">删除<b>${stats.deleted}</b></span>
      <span class="stat added">新增<b>${stats.added}</b></span>
      <span class="stat modified">修改<b>${stats.modified}</b></span>
    </div>
    ${
      hunks.length > 0
        ? `<h2>差异块清单</h2>
    <table>
      <thead><tr><th style="text-align:right">#</th><th style="text-align:right">对比视图行范围</th><th style="text-align:right">新增行</th><th style="text-align:right">删除行</th><th style="text-align:right">修改行</th></tr></thead>
      <tbody>${hunkRows}</tbody>
    </table>`
        : ""
    }
    <p class="note">本报告由 PairScope 对镜生成，仅反映导出时刻的对比结果。</p>`;
  const stamp = new Date().toISOString().slice(0, 10);
  const baseName = `${left.name}-vs-${right.name}`.replace(/[\\/:*?"<>|]/g, "_");
  return exportReport(`PairScope-文件对比报告-${baseName}-${stamp}.html`, "PairScope 文件对比报告", body);
}
