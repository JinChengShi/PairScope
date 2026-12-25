# 对镜 · PairScope

把两份文件、两棵目录并排放在镜前，让每一处新增、删除与修改被精准照见。本地优先，无遥测，文件不离开你的电脑。

![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB)
![React](https://img.shields.io/badge/React-19-61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6)
![Rust](https://img.shields.io/badge/Rust-2021-DEA584)
![License](https://img.shields.io/badge/License-MIT-green)

[![下载最新版](https://img.shields.io/badge/%E2%AC%87%20%E4%B8%8B%E8%BD%BD%E6%9C%80%E6%96%B0%E7%89%88-Windows%20%C2%B7%20macOS-2ea44f?style=for-the-badge&logo=windows)](https://github.com/JinChengShi/PairScope/releases/latest)

> 💾 Windows 10 / 11 x64，或 macOS 11+（Intel 与 Apple Silicon 通用）。Release 里提供四种包：**Windows 安装版**（推荐）、**Windows 便携版**（绿色免安装，单个 exe）、**MSI**（批量部署）、**macOS 通用 dmg**。
> 📖 **使用说明**：[docs/USAGE.md](docs/USAGE.md)
> 从安装、界面导览到文件对比、目录同步、撤销恢复与报告导出，第一次用建议先读这份。

## 为什么是「对镜」

日常核对文件时，真正费时间的不是“看”，而是“改对 + 改完能反悔”。对镜围绕三件事设计：

1. **照见差异**：文本按行 + 行内字符级高亮，二进制按十六进制字节对照；
2. **安全修改**：差异块复制、整文件覆盖、就地编辑，写前自动备份，可多步撤销；
3. **批量化**：目录多选、批量复制、镜像同步、快照回滚，改错也能整体恢复。

## 功能

| 模块 | 说明 |
| --- | --- |
| 文件对比 | 双栏虚拟滚动、行级 + 行内字符级差异高亮、折叠相同行、差异导航 `F7 / Shift+F7`、右侧差异总览条可点击跳转 |
| 比较规则 | 忽略空白、忽略大小写；输出始终保留原始行文本 |
| 差异块合并 | 「本处复制到右侧 / 左侧」，仅重写当前差异块覆盖的行，保留目标文件编码与换行风格 |
| 就地编辑 | 对比窗口内左右双栏直接编辑，`Ctrl/Cmd + S` 保存并重新对比，`Esc` 取消；自动保持原编码（UTF-8 / UTF-16 / GB18030 / Latin-1 等）与换行风格 |
| 整文件操作 | 用一侧覆盖另一侧、交换左右、重新加载 `F5`、拖入文件替换对应侧、定位文件所在目录 |
| 撤销修改 | 编辑保存、整文件覆盖、差异块复制写前自动备份，可连续点击「撤销修改」逐步回退，并还原修改时间 |
| 二进制对比 | 十六进制并排视图（16 字节/行），差异字节高亮，上一处 / 下一处差异跳转，按页加载大文件 |
| 目录对比 | 目录树 / 差异清单两种视图、状态筛选、关键词过滤、仅显示差异、忽略 `.git` 等常见目录、按名称 / 大小 / 时间排序、全部展开 / 折叠 |
| 多选操作 | 单击勾选 / 取消、`Shift + 单击` 连选、按住拖动连续勾选、全选 / 取消全选；批量复制到另一侧并生成快照 |
| 目录同步 | 同步方向选择、镜像同步、可选删除；执行前确认预览（复制 / 覆盖 / 删除数量），结果报告与失败明细 |
| 同步撤销 | 同步前自动创建文件系统快照，一键回滚本次新建、覆盖与删除；单文件修改也有独立撤销栈 |
| 单侧预览 | 仅在一侧存在的文件可直接预览文本内容（大文件与二进制显示元信息），再返回目录 |
| 报告导出 | 目录对比与文件对比均可导出独立 HTML 报告（统计、条目明细、差异块清单，支持深色模式） |
| 路径重选 | 目录对比页顶部的左右路径栏可点击，随时重新选择文件夹或文件 |
| 交互细节 | 浅 / 深主题、可折叠单实例窗口、扫描进度与取消、页面过渡动效、品牌设计令牌统一配色 |

### 关键设计：修改前必留后路

- 所有单文件写入都先原子写临时文件再替换，不会留下半截文件；
- 编辑保存 / 整文件覆盖 / 差异块复制在写入前自动备份到应用数据目录，支持多步撤销并恢复原修改时间；
- 目录批量同步在**任何写入之前**先生成完整快照并落盘，快照失败则整体中止（fail-closed），事后可整批撤销；
- 目录扫描对近期刚修改的等大小文件始终按内容哈希判定，跨文件系统的时间戳误差仅在文件确实陈旧时用于快速路径，避免把真实改动误判为相同。

## 技术栈

| 层 | 选型 | 理由 |
| --- | --- | --- |
| 桌面壳 | Tauri 2 | 安装包约 10 MB，使用系统 WebView2 / WKWebView，内存占用低 |
| 前端 | React 19 + TypeScript 5.8 + Vite 6 | 生态成熟，类型安全，迭代快 |
| 样式 | Tailwind CSS 4（仅布局）+ 设计令牌 | `brand/04-color/tokens.css` 为唯一色彩来源，颜色 / 圆角 / 字体全部走 `--ps-*` 变量 |
| 状态与列表 | Zustand · `@tanstack/react-virtual` | 十万行级差异视图虚拟滚动，状态集中管理 |
| Rust 核心 | `ps-core` · `ps-fs` · `ps-sync` · `ps-cli` | 编码 / 换行 / diff；扫描 / 哈希 / 原子写 / 快照；计划 / 执行 / 撤销；测试与基准 |
| 本地存储 | `tauri-plugin-store` + 文件系统快照 | 无数据库，配置与备份都是可见文件 |

详细选型理由见 [技术选型对比报告](docs/tech-selection.md)。

### 仓库结构

```
PairScope/
├─ src/                     前端（React 19 + TS + Vite）
│  ├─ components/           StartView / CompareView / DirCompareView / DiffGrid / BinaryHexView 等
│  ├─ store/                Zustand 对比状态管理
│  └─ lib/                  backend IPC 封装、报告生成、类型、示例数据
├─ src-tauri/               桌面壳（Tauri 2 命令、插件、权限、图标）
├─ crates/
│  ├─ ps-core/              纯函数：编码、换行、行切分、diff、hunk
│  ├─ ps-fs/                扫描、忽略、BLAKE3、原子写、快照
│  ├─ ps-sync/              同步计划、执行、校验、撤销
│  └─ ps-cli/               核心 CLI：测试、基准、故障注入
├─ brand/                   品牌资产（手册、Logo、图标、 tokens、预览图）
├─ docs/                    PRD、技术选型、使用说明
└─ .github/workflows/       ci.yml · release.yml
```

## 环境要求

- Node.js ≥ 20（开发时用 24 验证）· npm
- Rust stable（edition 2021）
- Windows：`x86_64-pc-windows-msvc` + Visual Studio Build Tools（含 C++ 桌面开发组件）+ WebView2 运行时（Win11 自带，Win10 多数已随 Edge 安装）
- macOS：Xcode Command Line Tools（`xcode-select --install`），WebView 为系统自带 WKWebView

## 开发

```bash
npm install          # 安装前端依赖
npm run dev          # 仅前端（浏览器预览，http://localhost:1420，使用内置示例数据）
npm run app:dev      # 启动 Tauri 桌面开发窗口（带热更新）
npm run build        # tsc --noEmit + vite build
```

仅调界面可只跑 `npm run dev`，浏览器打开 http://localhost:1420 —— 此时文件系统相关命令不可用，使用内置示例数据演示。

Rust 核心测试与验证：

```bash
cargo test                                   # 运行核心 crate 单测（默认不编译 src-tauri）
cargo clippy -p ps-core -p ps-fs -p ps-sync -p ps-cli --all-targets -- -D warnings
cargo run --release -p ps-cli -- spike       # M0 技术验证：S1 大文本 diff / S4 编码样本 / S5 同步故障注入
```

## 构建

```bash
npm run app:build                    # 生成 exe + 安装包（NSIS / MSI）
npm run tauri build -- --no-bundle   # 只生成可执行文件
```

macOS 需在 macOS 上构建（交叉编译不了 dmg）：

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri build -- --target universal-apple-darwin   # 产出 .app 与 .dmg
```

仓库内的 `.github/workflows/release.yml` 与 TrailBook 一致：推送 `v*` tag 或手动触发时，使用 GitHub 的 Windows / macOS runner 并行构建四个包（NSIS 安装版、MSI、便携版、macOS 通用 dmg），自动上传到对应 Release；Release 不存在时自动创建，并统一补写附件说明标签。

产物位置：

- 可执行文件：`src-tauri/target/release/pairscope.exe`
- 安装包：`src-tauri/target/release/bundle/`
- macOS 通用包：`src-tauri/target/universal-apple-darwin/release/bundle/dmg/`

> `target/debug/pairscope.exe` 是开发模式产物，它会去请求 `http://localhost:1420`，**不能直接双击运行**。要独立运行请用 release 版本。

发版步骤：

```bash
# 1. 更新 src-tauri/tauri.conf.json 与 package.json 的版本号并提交
# 2. 打 tag 并推送（例如 v0.1.1）
git tag -a v0.1.1 -m "PairScope 对镜 v0.1.1"
git -c http.version=HTTP/1.1 push origin v0.1.1
# 3. 打开仓库 Actions 查看「发布构建」，完成后到 Releases 下载各平台产物
```

## 数据与隐私

- 应用**不发起任何网络请求**，无账号、无遥测、无自动更新检查；只有你主动点击「导出报告」时才会把报告写到你选择的本地路径；
- 配置与最近记录由 `tauri-plugin-store` 保存在应用数据目录：

```
Windows  %APPDATA%\app.pairscope.desktop\
macOS    ~/Library/Application Support/app.pairscope.desktop/
```

- 单文件撤销备份位于应用数据目录的 `file-undo/`；目录同步快照由同步流程写入应用数据目录；
- 应用不修改文件系统之外的任何内容，卸载程序不会删除应用数据目录，需要彻底清理时手动删除该目录即可。

## 部署到其他机器

| 场景 | 需要拷贝 |
| --- | --- |
| 便携使用 | `PairScope_<版本>_x64_portable.exe`，单文件即用（依赖系统 WebView2） |
| 安装到本机 | `PairScope_<版本>_x64-setup.exe`（NSIS 安装包，推荐）或 `.msi` |
| macOS | `PairScope_<版本>_universal.dmg`，拖入「应用程序」即可 |

## 文档

- [使用说明（面向使用者）](docs/USAGE.md)
- [MVP 产品需求文档](docs/prd-mvp.md)
- [技术选型对比报告](docs/tech-selection.md)
- [品牌视觉手册](brand/pairscope-brand-book.html)

## 路线图

- [ ] 自定义目录过滤规则（包含 / 排除通配符）
- [ ] 文本对比搜索与替换
- [ ] 三方合并
- [ ] 快捷键帮助面板与自定义
- [ ] 最近对比会话与收藏

## 许可证

[MIT](LICENSE)。字体 Inter、Noto Sans SC、JetBrains Mono 采用 SIL OFL 1.1；第三方组件许可见 `THIRD_PARTY_LICENSES`。
