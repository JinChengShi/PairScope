# PairScope 对镜 — 桌面技术选型对比报告

| 项 | 内容 |
|---|---|
| 文档版本 | v1.0 |
| 状态 | 已定：方案 A（Tauri 2），待 M0 Spike 验证 |
| 日期 | 2026-12-25 |
| 关联文档 | [MVP PRD](prd-mvp.md) · [设计令牌](../brand/04-color/tokens.json) · [UI 预览](../brand/06-ui-kit/pairscope-ui-dark.png) |
| 默认假设 | Windows 10 1809+ / Windows 11 x64 首发；小团队；界面需高保真还原品牌 tokens |

---

## 1. 结论摘要（TL;DR）

**推荐方案 A：Tauri 2（Rust 宿主 + 系统 WebView）+ Web 前端（React / Svelte + TypeScript）**，综合得分 **4.10 / 5**。

- 与第二名 Electron（**4.05**）差距很小，**真正的决定因素是团队栈**：
  - 团队以 TypeScript / Web 为主、优先最快出活 → 选 **Electron**（前端代码可与 Tauri 方案复用）；
  - 愿意引入 Rust 写核心模块、在意安装包体积、内存与长期性能 → 选 **Tauri 2**（本报告默认推荐）；
  - 团队是 C# / .NET → 选 **Avalonia**（3.80）；
  - Qt 6（3.75）只有在需要极致原生性能且有 C++/Qt 人力与预算时才考虑；
  - PySide6（2.95）不推荐用于本项目。
- **无论选哪个，都先过 M0 Spike 门槛**（第 8 节）：10MB 文本对比 < 2s 且可取消、100,000 行滚动稳定 60fps、10,000 文件目录（含哈希）≤ 10s、编码样本集全部正确、原子写 + 快照 + 撤销故障注入无数据丢失。
- Tauri 方案下，**diff / 编码 / 目录模型 / 同步是纯 Rust crate（可 CLI 单测）**，UI 层只负责渲染与交互；若 Spike 不达标，切 Electron 时前端与设计资产可 95% 复用。

---

## 2. 需求与约束（来自 PRD）

| 约束 | 说明 | 对选型的影响 |
|---|---|---|
| 平台 | Windows 首发；未来 macOS / Linux | 跨平台框架优先；MVP 可利用 Windows 一致性降低风险 |
| 核心 UI | 双栏高密度等宽文本、虚拟列表、差异四重编码、精确还原品牌 | Web 技术对 `tokens.css` 还原度最高；原生方案需手工映射 Token |
| 文件能力 | 递归遍历、哈希、原子写、快照、读长路径、保留 mtime | 需要成熟的文件系统 API 或系统语言 |
| 性能 | 10MB 文本 / 10 万行视图 / 1 万文件目录 | diff 与哈希应放在可并行、可取消的非阻塞层 |
| 安全模型 | 快照先行（fail-closed）、计划预览、撤销、校验 | 核心逻辑必须可单测、可故障注入；避免逻辑散落在 UI |
| 中文环境 | GBK / GB18030、CRLF、中文文件名、中英双语 | 需要可靠的编码检测库与完整 Unicode 处理 |
| 分发 | 安装包小、代码签名、后续自动更新 | 关注打包工具链与签名 / 更新成熟度 |
| 成本 | 小团队；许可清晰可商用 | 优先 MIT / Apache-2.0；慎用 LGPL 复杂场景 |

---

## 3. 候选方案概览

| 代号 | 方案 | 架构一句话 | 安装包量级* | 内存量级* |
|---|---|---|---|---|
| A | **Tauri 2** | Rust 宿主 + 系统 WebView（Win：WebView2 / macOS：WKWebView / Linux：WebKitGTK）+ 任意 Web 前端 | 约 5–20 MB | 约 80–180 MB |
| B | **Electron** | 内置 Chromium + Node.js 主进程 + Web 渲染进程 | 约 70–120 MB | 约 180–350 MB |
| C | **Avalonia 11** | .NET（C# / XAML / MVVM）+ Skia 自绘 | 约 50–90 MB（自包含） | 约 80–160 MB |
| D | **Qt 6（C++ / QML）** | C++ 原生 + QML 界面，可选 QWidget 自绘 | 约 30–60 MB | 约 60–150 MB |
| E | **PySide6（Python + Qt）** | Python 逻辑 + Qt Widgets / QML | 约 150–250 MB | 约 150–300 MB |

\* 量级参考，最终以 M0 实测为准。

补充：Wails（Go + WebView）定位与 Tauri 接近但桌面插件生态更小；Flutter Desktop 文本选择 / 桌面控件与文件工具生态较弱；Rust 原生 GUI（egui / iced / Slint）中文 IME、无障碍、文本排版仍需大量自建。三者均不进入本轮评分。

### 3.1 架构示意（方案 A：Tauri 2）

```
┌──────────────────────────── 前端（WebView2 / TypeScript）───────────────────────────┐
│  React / Svelte + TanStack Virtual 虚拟列表 + 行高 22/24px + tokens.css              │
│  开始页 · 目录树 · 双栏差异视图 · 差异清单 · 同步计划 / 结果对话框 · 设置            │
└───────────────────────────────▲──────────────────────────────────────────────────────┘
                 invoke(cmd)    │    event(progress / scan-progress)  分页 / 紧凑结构
┌───────────────────────────────┴──────────────────────────────────────────────────────┐
│                        Tauri 2 Host（Rust，IPC 薄封装 + 窗口/插件）                    │
│  plugins: dialog · fs · store · single-instance · clipboard · updater(P1)             │
├──────────────────────────────────────────────────────────────────────────────────────┤
│  crates/ps-core      纯函数：编码检测解码、换行归一、行切分、行级/词级 diff、hunk     │
│  crates/ps-fs        目录扫描、忽略规则、BLAKE3 哈希缓存、长路径、原子写、快照        │
│  crates/ps-sync      同步计划（dry-run / 校验 / 冲突跳过）→ 执行 → 校验 → 撤销        │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. 评分矩阵

### 4.1 权重（总和 100）

| 准则 | 权重 | 说明 |
|---|---:|---|
| 开发效率与生态 | 25 | UI 迭代速度、diff / 编码 / 高亮库、招人与维护成本 |
| UI 渲染与大文件性能 | 20 | 10 万行虚拟滚动、大文本 diff 响应、后台可取消 |
| 系统集成与桌面体验 | 15 | 原生对话框、菜单、拖拽、高 DPI、中文 IME、长路径、托盘 |
| 安装包体积与资源占用 | 15 | 安装包大小、内存、启动速度 |
| 跨平台一致性 | 10 | 为后续 macOS / Linux 铺路的成本 |
| 分发、签名与安全维护 | 10 | 安装器、代码签名、公证、自动更新、安全补丁负担 |
| 许可与长期成本 | 5 | 许可证合规、商业授权费用 |

### 4.2 评分（1–5 分）

| 准则（权重） | A Tauri 2 | B Electron | C Avalonia | D Qt 6 | E PySide6 |
|---|---:|---:|---:|---:|---:|
| 开发效率与生态（25） | 4 | 5 | 3 | 2 | 3 |
| UI 渲染与大文件性能（20） | 4 | 3 | 4 | 5 | 2 |
| 系统集成与桌面体验（15） | 4 | 5 | 4 | 5 | 4 |
| 安装包体积与资源占用（15） | 5 | 2 | 4 | 4 | 2 |
| 跨平台一致性（10） | 3 | 5 | 4 | 5 | 4 |
| 分发、签名与安全维护（10） | 4 | 4 | 4 | 3 | 3 |
| 许可与长期成本（5） | 5 | 5 | 5 | 2 | 4 |
| **加权总分** | **4.10** | **4.05** | **3.80** | **3.75** | **2.95** |

**评分依据摘要**

- **Tauri 2**：Web 前端对 `tokens.css` 与预览稿还原度最高、迭代快；Rust 做 diff / 哈希 / 原子写性能足且包体最小；扣分在 WebView 跨平台差异（MVP 只发 Windows 可规避）与 Rust 学习成本（核心收敛在 3 个 crate，可 CLI 测试）。
- **Electron**：生态与桌面 API 最完整、纯 TS 团队效率最高、跨平台最一致；扣分在包体与内存、以及需持续跟进 Chromium 安全更新；大负载需放 Worker 或 Rust sidecar。
- **Avalonia**：单一 C# 技术栈、原生渲染、包体适中、MIT；但 XAML 生态与 UI 人才面窄于 Web，`tokens.css` 需手工映射为 XAML 资源，复杂文本虚拟化需自绘控件。
- **Qt 6**：性能与原生体验最好；但 C++ 开发成本高、LGPL 动态链接 / 商业授权需法务评估、工业风控件改造成本大。
- **PySide6**：原型快，但大文件文本渲染、打包体积与启动速度风险高，不适合作为正式桌面产品底座。

---

## 5. 逐项分析

### 方案 A · Tauri 2（推荐）

- **架构**：Rust 宿主管理窗口、文件系统与核心计算；前端跑在系统 WebView（Windows 用 WebView2，基于 Chromium，渲染行为与 Chrome 基本一致）；前后端通过 `invoke` 命令与事件通信。
- **关键库**：`tauri` 2.x、`tauri-plugin-dialog / fs / store / single-instance / clipboard / updater`；前端 React 或 Svelte + TypeScript + `@tanstack/virtual`（或 `svelte-virtual-list`）；Rust 侧 `similar`（Patience / Myers）、`dissimilar`（词级 diff）、`encoding_rs` + `chardetng`、`ignore` / `walkdir`、`blake3`、`tempfile`、`filetime`、`serde`、`tokio`、`tracing`、`rayon`。
- **优势**
  1. 安装包与内存量级最小，启动快，安装体验轻盈；
  2. Web 前端对品牌设计系统（tokens.css / 组件 / 动效）还原度最高，深 / 浅主题用 CSS 变量即完成；
  3. 核心计算在 Rust，diff、哈希、文件写入天然适合并行与取消令牌（`AtomicBool` / `CancellationToken`）；
  4. MIT / Apache-2.0 双许可，无商业授权负担；
  5. 内置 updater 支持签名清单。
- **劣势与风险**
  1. 需要 Rust 能力（至少 1 人；核心代码集中在纯逻辑 crate，前端 TS 开发者不直接写 Rust 也可推进）；
  2. WebView 跨平台不一致（WebKitGTK / WKWebView 差异），MVP 只发 Windows 可规避，macOS / Linux 需额外回归；
  3. Win10 旧环境可能缺少 WebView2 Runtime → 安装器需检测并引导安装（Win11 自带，多数 Win10 已随 Edge 更新安装）；
  4. IPC 大载荷需设计：人工确认分页返回（每页 ≤ 2000 行）、紧凑结构体、进度事件节流；不得把 10MB 文本整段往返；
  5. 生态插件较 Electron 少（系统菜单、托盘、文件关联需少量自写 Rust）。
- **适配结论**：与 PRD 的「Windows 首发 + 高保真品牌界面 + 安全同步核心」高度契合，作为默认方案。

### 方案 B · Electron

- **架构**：主进程（Node.js）负责窗口、菜单、文件操作；渲染进程为 Chromium；`preload` + `contextBridge` 暴露最小 API；大文本 diff 放 `worker_threads` 或 Rust sidecar 二进制。
- **关键库**：`electron` + `electron-builder`（NSIS / MSI）；`diff`（jsdiff）、`diff-match-patch`（词级）、`iconv-lite` + `jschardet`、`hasha` / `crypto`（BLAKE3 需原生模块或 wasm）、`electron-updater`。
- **优势**：纯 TypeScript 全栈，团队上手最快；Chromium 版本内置，跨平台渲染一致；桌面 API（菜单、托盘、文件关联、协议、更新）最成熟；设计还原同 Tauri（都是 Web）。
- **劣势与风险**：安装包 70–120MB、内存 180–350MB；需跟进 Chromium 安全版本并定期发版；需严格安全配置（`contextIsolation: true`、`nodeIntegration: false`、sandbox、禁止远程内容）；Node 侧大量同步文件 IO 会卡主进程，必须异步 + Worker。
- **适配结论**：如果团队是纯 TS 且希望以最快速度出 MVP，这是最稳的备选；与方案 A 前端代码可整体复用。

### 方案 C · Avalonia 11

- **架构**：.NET 8/9 + C# + XAML（MVVM）；Skia 渲染；单进程。
- **关键库**：`DiffPlex`（行级 / 字符级 diff，可自实现 Patience）、`System.Text.Encoding.CodePages`（需注册 GB18030 provider）、BLAKE3（`Blake3` NuGet）、`Velopack`（打包与更新）、AvaloniaEdit（若需语法高亮，P1）。
- **优势**：单一语言、原生渲染性能好、启动快、自包含包体适中；MIT 许可；无浏览器内核安全补丁负担。
- **劣势与风险**：需团队具备 C#/.NET 桌面经验；XAML 样式需把 tokens.json 映射为资源字典，迭代比 Web 慢；大文本虚拟化要自定义控件（`ItemsRepeater` 或自绘 `DrawingContext`）；社区控件质量参差，对话框 / 托盘可能需自写；UI 人才储备少于 Web。
- **适配结论**：仅在团队 .NET 积累明显时选择。

### 方案 D · Qt 6（C++ / QML）

- **优势**：性能、原生体验、跨平台成熟度最高；C++ 直接控制文件系统与线程；包体可控。
- **劣势与风险**：C++ 开发与调试成本高；QML 做高密度等宽差异视图仍需自绘；LGPLv3 需动态链接且需法务确认分发方式，商业授权费用高；界面要改成现代开发者工具风格改造成本大；diff / 编码库多需自行拼装（可用 `dtl`、`uchardet`、`botan` 等）。
- **适配结论**：不推荐作为小团队 MVP 首选。

### 方案 E · PySide6

- **优势**：Python 开发快、Qt 控件丰富。
- **劣势与风险**：10 万行文本渲染与滚动性能压力大；打包（PyInstaller / Nuitka）体积 150–250MB 且启动慢；GIL 下大文件 diff 需多进程；类型与重构保障弱；LGPL 同样需注意。
- **适配结论**：不推荐。

---

## 6. 关键技术专题（跨方案设计）

### 6.1 Diff 引擎

- 行级：优先 Patience，退化时用 Myers（`similar` 默认提供 Patience / Myers / LCS）；输出 `Vec<DiffRow>`：`same / add / del / mod`，其中 `mod` 为对齐后的相邻 `del + add` 配对。
- 词级行内高亮（P1）：`dissimilar` 或 `diff-match-patch`；按「词 / 标点 / CJK 字」切分，限制单行最大 2,000 字符。
- 大文件策略（P0 必须）：按行哈希（BLAKE3 或 xxh3）先做相同行粗筛，再对差异区间计算 diff；> 50MB 仅返回 hunk 列表，前端按需拉取分页；比较过程支持取消令牌与进度事件。
- 数值格式：行号为 1-based；hunk 结构体包含左右起始行、行数、类型、预览摘要。

### 6.2 编码与换行

- 检测顺序：BOM（UTF-8 / UTF-16 LE / BE）→ 严格 UTF-8 校验 → GB18030 → Latin-1；替换字符比例 > 1% 提示可能误判。
- 比较前把行尾统一归一化（`\r\n` / `\r` → `\n`）并记录原始换行类型；「忽略换行差异」关闭时行尾不同标记为修改并附格式提示。
- 文件末尾无换行符单独作为格式提示，不默认视为差异。

### 6.3 差异视图渲染

- 固定行高虚拟列表（22 / 24px 两档），只渲染可视区 ± 10 行；折叠相同行（> 6 行相同折叠为 1 行）。
- 代码行用等宽字体（JetBrains Mono → Cascadia Code → Consolas），关闭连字；行号列宽度按最大行号位数固定（`tabular-nums`）。
- 四重编码：行底色 + 左侧 3px 色条 + gutter 符号（+ − ~）+ 选中态靛蓝；词级高亮用同色系加深 500 透明度。
- 性能红线：单帧渲染不超 16ms；滚动时不触发 diff 计算；高亮层独立，避免整页重排。

### 6.4 目录对比与哈希

- 并行遍历（`ignore` / `walkdir` + `rayon` 或等价线程池）；符号链接不跟随；权限拒绝目录记录到 `skipped` 列表。
- 哈希缓存：`(path, size, mtime_ns, blake3)` 存本地缓存文件（或在会话内缓存），二次扫描复用；大小不同直接判定修改，不再哈希。
- 状态模型：`LeftOnly`（−）/ `RightOnly`（+）/ `Modified`（~）/ `Same`（=）；目录状态由子项聚合。

### 6.5 同步安全实现

1. `plan`（纯函数）：输入扫描结果 + 勾选项 + 方向 → `Vec<SyncAction>`（CreateDir / Copy / Overwrite / Delete / Skip(reason)）；
2. 二次校验：执行前重新读取目标元数据，与计划快照不一致则 Skip（`TargetChanged`）；
3. 快照：目标侧受影响文件复制到 `snapshots/<id>/files/...`，写 `manifest.json`（含哈希、模式、mtime、动作），校验哈希后继续；
4. 执行：临时文件 `.pairscope.tmp` 写入 → `fsync` → 原子 `rename`；删除 = 移入快照后移除原文件；保留 mtime；逐项 hash 校验；
5. 报告：`success / skipped / failed` 列表 + 总量；写入操作日志；
6. 撤销：读取 `manifest.json`，逆序恢复 / 删除本次新增 / 校验哈希；失败项单独列出并保留快照。

### 6.6 设置与数据位置（Windows）

```
%LOCALAPPDATA%\PairScope\
├─ settings.json         # 主题、语言、忽略目录、快照保留数等
├─ recent.json           # 最近 10 条对比
├─ logs\sync-*.log       # 同步 / 撤销日志（不含文件内容）
└─ snapshots\<id>\       # 快照：files\... + manifest.json
```

### 6.7 签名、更新与分发

- Windows：Authenticode 代码签名（OV / EV 证书，需提前申请），安装器与主程序同时签名并加时间戳；发布产物提供 SHA-256。
- 安装器：Tauri `nsis` / `msi` 或 `electron-builder` NSIS / MSIX；Avalonia 用 Velopack 或 MSIX。
- 更新：Tauri updater（签名 manifest）或 `electron-updater`；MVP 不做静默自动更新，仅官网手动下载 + 版本提示（P1 再启用）。
- 第三方许可：Inter、Noto Sans SC、JetBrains Mono 均为 SIL OFL 1.1，随安装包附许可文本；Tauri / Electron / Avalonia 为 MIT / Apache-2.0。

### 6.8 测试策略

- 核心 crate / 模块纯函数单测 + golden 文件对比（`fixtures/` 版本化样本集）；
- CLI 驱动集成测试：目录扫描、同步计划、执行、撤销全链路；
- 故障注入：只读目标、目标被占用、磁盘写入异常（mock 写入器）、快照目录不可写、执行中断；
- UI：E2E 冒烟（打开文件 → 导航差异 → 同步 → 撤销）；手工走查对照 UI 预览图与 tokens；
- 性能基准脚本纳入仓库，PR 改动 diff / 渲染相关代码时运行。

---

## 7. 推荐架构（方案 A：Tauri 2）与仓库结构

```
pairscope/
├─ apps/
│  └─ desktop/                 # Tauri 2 应用
│     ├─ src/                  # 前端：React/Svelte + TS + 虚拟列表 + tokens.css
│     │  ├─ features/start/    # 开始页、最近对比
│     │  ├─ features/file/     # 双栏文本对比
│     │  ├─ features/dir/      # 目录树 / 差异清单
│     │  ├─ features/sync/     # 同步计划、结果、撤销
│     │  └─ features/settings/
│     └─ src-tauri/            # 命令封装、窗口、插件、updater
├─ crates/
│  ├─ ps-core/                 # 编码、换行、文本模型、diff、hunk（无 IO，纯函数）
│  ├─ ps-fs/                   # 扫描、忽略、哈希缓存、原子写、快照、长路径
│  ├─ ps-sync/                 # 计划、执行、校验、撤销
│  └─ ps-cli/                  # 核心 CLI，用于单测 / 故障注入 / 基准
├─ packages/
│  └─ tokens/                  # 由 brand/04-color/tokens.css 同步的 UI 变量
├─ fixtures/                   # 编码 / 换行 / 大文件 / 目录样本
├─ docs/                       # PRD、技术选型、ADR
└─ brand/                      # 品牌资产（现有）
```

**IPC 命令草案**

| 命令 | 说明 |
|---|---|
| `open_target(side, path)` | 校验路径并返回元信息（类型、大小、编码、换行、哈希） |
| `compare_files(left, right, options) → diff_id` | 启动后台对比，返回 id；通过事件推送进度 |
| `get_diff_page(diff_id, offset, limit)` | 分页拉取行数据与 hunk 摘要（每页 ≤ 2000 行） |
| `scan_directory(left, right, options) → scan_id` | 目录扫描，事件推送进度、可取消 |
| `get_tree_page(scan_id, ...)` / `get_diff_entries(scan_id, filter)` | 树与差异清单分页 |
| `plan_sync(selection, direction, mirror) → plan` | 生成计划（dry-run，不写盘） |
| `execute_sync(plan_id, confirm_token)` | 快照 → 执行 → 校验，事件推送进度 |
| `cancel(job_id)` | 取消对比 / 扫描 / 同步（当前项完成后停止） |
| `undo_sync(snapshot_id)` | 撤销并校验 |
| `get_settings()` / `save_settings()` | 设置读写 |

**前端技术建议**：TypeScript + React（或 Svelte）；`@tanstack/virtual` 虚拟列表；Zustand / Redux 管理对比状态；不使用现成代码编辑器作为主视图（自绘虚拟行更可控、更贴合差异对齐与性能目标）；样式层直接消费 `brand/04-color/tokens.css`。

---

## 8. M0 技术验证（Spike）与通过门槛

在任何业务代码之前完成；若选 Electron，同样跑这套基准用于对比。

| 编号 | 验证项 | 方法 | 通过门槛 |
|---|---|---|---|
| S1 | 大文本 diff | 生成 1MB / 10MB 文本（10% / 50% 差异），测 diff 计算 + IPC + 首屏 | 1MB 端到端 < 300ms；10MB < 2s；取消点击后 200ms 内有反馈；峰值内存 < 300MB |
| S2 | 10 万行渲染 | 100,000 行差异视图，含折叠、差异背景、行号、gutter | 滚动稳定 60fps；首屏 < 500ms；左右行对齐无抖动；DOM 节点数保持常数级 |
| S3 | 10,000 文件目录扫描 | 10,000 文件 / 200 目录（混合大小 + 部分相同内容） | 首次扫描 ≤ 10s；哈希缓存二次扫描 ≤ 2s；取消响应 < 200ms |
| S4 | 编码样本集 | 12 类样本：UTF-8、UTF-8 BOM、UTF-16 LE/BE、GB18030、Latin-1、CRLF/LF/CR/混合、二进制、空文件、超长行（> 10 万字符） | 全部按 PRD 规则识别与展示；手动切换编码生效；无乱码、无崩溃 |
| S5 | 原子写 + 快照 + 撤销 | CLI 原型执行覆盖 / 删除 / 取消 / 快照失败 / 目标变更 / 写入中断六类故障注入 | 全部无数据丢失；撤销后哈希一致；临时文件无残留 |
| S6 | 打包与安装 | 打出 NSIS / MSI 安装包；在干净 Win10 1809 与 Win11 虚拟机安装、启动、卸载；检测 WebView2 存在性 | 安装 → 启动成功；安装包体积符合预期；卸载无残留；WebView2 缺失时有引导 |
| S7 | 设计还原 | 用 Tauri（或 Electron）复刻 `brand/06-ui-kit/pairscope-ui-dark.png` 的主窗口骨架 | 颜色 / 字体 / 间距 / 四态配色与预览图肉眼无可辨差异（Token 走查通过） |

**决策门槛**：S1–S6 全部通过 → 采用 Tauri 2。若 S1 / S2 任一不达标且优化后仍不达标 → 切换到 Electron（复用前端与设计资产，核心可改为 Web Worker + Rust sidecar）。若团队无任何 Rust 资源且无法补齐 → 直接选 Electron，跳过 Tauri 试错。

---

## 9. 风险与缓解

| 风险 | 可能性 | 影响 | 缓解 |
|---|---|---|---|
| WebView2 运行时缺失（旧 Win10 / 精简系统） | 中 | 无法启动 | 安装器检测并引导安装 Evergreen Bootstrapper；企业离线环境提供离线安装包说明 |
| WebView 跨平台差异 | 高（后续） | macOS / Linux 回归成本 | MVP 仅发 Windows；后续按平台分别做兼容测试与降级 |
| Rust 学习与人力 | 中 | 进度 | 核心逻辑收敛在 3 个 crate 并配 CLI；前端 TS 独立推进；禁止 `unsafe` |
| IPC 大载荷卡顿 | 中 | 大文件体验差 | 分页 + 紧凑结构 + 事件节流；M0 实测门槛 S1 |
| 同步数据丢失 | 低（设计后） | 致命 | fail-closed 快照先行 + 原子写 + 校验 + 撤销；故障注入测试纳入 CI |
| diff 最坏复杂度 | 中 | 卡死 | 行哈希粗筛 + Patience + 超时降级 + 大文件简化模式 + 取消令牌 |
| 杀毒软件误报 / SmartScreen 拦截 | 中 | 安装转化低 | 尽早申请 OV / EV 签名证书；发布 SHA-256；稳定构建路径与签名主体 |
| Chromium / WebView 安全补丁 | 中 | 安全与维护负担 | Tauri 跟随系统 WebView 更新；Electron 需定期升级并重新发版 |
| 许可合规 | 低 | 法务风险 | Tauri / Electron / Avalonia 为 MIT / Apache-2.0；字体 OFL 附许可；Qt 方案需法务评估 LGPL |
| 设计还原偏差 | 中 | 品牌不一致 | Token 单一来源；每个里程碑对照 UI 预览图走查 |

---

## 10. 决策建议与待确认项

### 10.1 决策树

1. 团队主力是 **C# / .NET**？→ **Avalonia 11**。
2. 团队主力是 **TypeScript / Web** 且希望最快出 MVP、不排斥 100MB 级包体？→ **Electron**。
3. 团队愿意维护 Rust 核心、重视小包体 / 低内存 / 长期性能？→ **Tauri 2**（默认推荐，先跑 M0 Spike）。
4. 仅当具备 C++ / Qt 人力、且愿意承担 LGPL 或商业授权 → **Qt 6**。

### 10.2 推荐行动顺序

1. 评审并确认 `docs/prd-mvp.md` 第 14 节的默认决策（平台、同步默认方向、删除处理、镜像是否进 MVP）；
2. 若认可默认推荐：按第 7 节搭仓库骨架（`apps/desktop` + `crates/ps-core|ps-fs|ps-sync|ps-cli`），优先写 `ps-core` 与 `ps-cli`，执行第 8 节 S1–S6；
3. 并行启动 Windows 代码签名证书申请与商标 / 域名检索；
4. Spike 通过后冻结技术栈并进入 M1（FR-01 ~ FR-12）。

### 10.3 决策结果（2026-12-25 确认）

| 问题 | 决策 |
|---|---|
| 分发与商业模式 | GitHub 公开发布，**开源免费**；建议 MIT 许可 |
| 技术栈 | **方案 A：Tauri 2 + Rust + React 19 + TypeScript + Vite 6**（参考本地 TrailBook 工程） |
| MVP 首发平台 | Windows 10 1809+ / 11 x64；macOS 随后复用通用 dmg 流程；Linux P2 |
| Rust 核心 | 接受，拆为 `crates/ps-core · ps-fs · ps-sync · ps-cli` |
| 同步默认方向、删除处理、镜像是否进 MVP | 见 PRD 第 14 节（待产品评审确认） |

---

## 11. 决策记录（ADR 摘要）

**决策**：采用方案 A（Tauri 2 + Rust + React / TypeScript）。工程结构、依赖版本区间与 GitHub Actions 发布流程参考本地 `TrailBook` 项目（`e:\workspace\vibe_coding\TrailBook`），并针对文件对比产品做调整。

### 11.1 TrailBook 已验证的技术栈

来源：TrailBook 的 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`.github/workflows/release.yml`。

| 层 | TrailBook 选型 |
|---|---|
| 桌面壳 | Tauri 2（Rust edition 2021，MSRV 1.77） |
| 前端 | React 19.1 · TypeScript 5.8 · Vite 6.3 · react-router-dom 7 · react 19 |
| 样式 | Tailwind CSS 4.1（`@tailwindcss/vite`） |
| Tauri 插件 | `tauri-plugin-dialog` 2 · `tauri-plugin-sql` 2（SQLite） |
| Rust 依赖 | serde · serde_json · reqwest（AI 调用） |
| 发布 | GitHub Actions：`windows-latest` 构建 NSIS / MSI / 便携 exe；`macos-15` 构建 universal dmg，lipo 合并后 ad-hoc 重签；tag `v*` 触发，`gh release` 上传并回填附件说明 |

### 11.2 PairScope 最终选型

| 层 | 选型 | 与 TrailBook 的关系 |
|---|---|---|
| 桌面壳 | Tauri 2 | 沿用 |
| 前端 | React 19 + TypeScript 5.8 + Vite 6 | 沿用 |
| 样式 | `brand/04-color/tokens.css` 为单一来源；Tailwind 4 仅做布局工具类，颜色 / 圆角 / 字体一律 `var(--ps-*)` | 调整：不使用 Tailwind 默认色板，保证品牌还原 |
| 状态与虚拟列表 | Zustand + `@tanstack/react-virtual` | 新增：支撑 10 万行差异视图 |
| 图标 | `lucide-react` + 少量自绘 SVG（连廊菱形、同步箭头） | 新增 |
| 本地存储 | `tauri-plugin-store`（`settings.json` / `recent.json`）+ 文件系统快照 `snapshots/<id>/manifest.json` + 纯文本日志 | 替换：**不用 SQLite**（无关系型聚合需求） |
| Rust 核心 | `crates/ps-core`（编码 / 换行 / 文本模型 / diff / hunk）、`ps-fs`（扫描 / BLAKE3 / 原子写 / 快照 / 长路径）、`ps-sync`（计划 / 执行 / 校验 / 撤销）、`ps-cli`（单测、故障注入、基准）；`src-tauri` 只做命令封装与插件 | 新增：安全关键逻辑可单测、可故障注入 |
| Rust 依赖 | `similar` · `dissimilar` · `encoding_rs` · `chardetng` · `ignore` · `walkdir` · `blake3` · `tempfile` · `filetime` · `serde` · `thiserror` · `rayon` · `tracing`；Tauri 插件：`dialog` · `store` · `single-instance` · `log`（`updater` 为 P1） | 新增 |
| 网络 | MVP 不引入 `reqwest`、不发起任何网络请求；后续更新走 Tauri Updater（GitHub Releases `latest.json`） | 调整：本地优先，比 TrailBook 更严格 |
| 安全 | Tauri capabilities 最小权限 + 显式 CSP（**不设 `csp: null`**） | 调整 |
| 应用图标 | 直接使用品牌已导出的 `brand/03-icon/platform/pairscope.ico` / `pairscope.icns` 与 `brand/03-icon/app/png/` 多尺寸 PNG | 新增（已就绪） |
| 打包产物 | Windows：NSIS 安装包 · MSI · 便携 exe；macOS：universal dmg；附 `SHA256SUMS.txt` | 沿用 TrailBook `release.yml` 模式 |
| CI | 新增 `ci.yml`（`cargo fmt --check` · `cargo clippy -D warnings` · `cargo test` · `tsc --noEmit` · `vite build`）；沿用 `release.yml`（`v*` tag 触发） | 沿用 + 增强 |

**建议的仓库结构（兼容 TrailBook 的构建方式）**

```
PairScope/
├─ package.json                # React 19 + TS + Vite 6 + @tauri-apps/api 2
├─ src/                        # 前端：features/start · file · dir · sync · settings
├─ src-tauri/                  # Tauri 2 宿主（Cargo.toml 以 path 依赖引用 crates/*）
├─ crates/
│  ├─ ps-core/                 # 纯函数：编码、换行、行切分、diff、hunk
│  ├─ ps-fs/                   # 扫描、哈希缓存、原子写、快照、长路径
│  ├─ ps-sync/                 # 计划、执行、校验、撤销
│  └─ ps-cli/                  # 核心 CLI：单元/集成/故障注入/基准
├─ fixtures/                   # 编码 / 换行 / 大文件 / 目录样本
├─ docs/                       # PRD、技术选型、ADR
├─ brand/                      # 品牌资产（现有）
└─ .github/workflows/          # ci.yml · release.yml
```

**开源合规**：项目许可建议 **MIT**（简单、对桌面工具最通用；也可 MIT OR Apache-2.0 双许可）；所选依赖均为 MIT / Apache-2.0 兼容；字体 Inter、Noto Sans SC、JetBrains Mono 为 SIL OFL 1.1，随安装包附 `THIRD_PARTY_LICENSES`；CI 增加 `cargo-deny`（或 `cargo-about`）做依赖许可检查。

**GitHub 开源发布策略**

- 仓库公开：`README`（中英）· `LICENSE` · `CONTRIBUTING` · Issue / PR 模板 · Dependabot；
- 发布：推送 `v*` tag 触发 `release.yml`，自动生成 / 更新 Release 并上传安装包与 `SHA256SUMS.txt`；
- 签名：MVP 阶段 Windows 不签名（README 说明 SmartScreen 提示与 SHA-256 校验方法），macOS 先 ad-hoc 签名（与 TrailBook 相同）；后续可选 **SignPath Foundation**（开源项目免费代码签名）或购买 OV / EV 证书，macOS 可选 Developer ID 公证；
- 成本：公开仓库的 GitHub Actions 与 Releases 免费，MVP 无任何付费服务依赖；
- 自动更新（P1）：Tauri Updater + GitHub Releases `latest.json`，更新签名私钥存 GitHub Actions Secrets，公钥写入 `tauri.conf.json`。
