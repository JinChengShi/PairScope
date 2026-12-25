# PairScope 对镜

**文件与目录差异对比桌面工具** —— 把两份文件、两棵目录并排放在镜前，让每一处新增、删除与修改被精准照见。

> PairScope / 对镜 · 开源免费（MIT）· 本地优先 · 无遥测

[![CI](https://github.com/JinChengShi/PairScope/actions/workflows/ci.yml/badge.svg)](https://github.com/JinChengShi/PairScope/actions/workflows/ci.yml)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB)
![React](https://img.shields.io/badge/React-19-61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6)
![Rust](https://img.shields.io/badge/Rust-2021-DEA584)
![License](https://img.shields.io/badge/License-MIT-green)

> 状态：**M2 目录对比（进行中）**。文件对比已实现 `open_target` / `compare_files` / `get_diff_page` / `toggle_fold` 四个 IPC 命令与双栏虚拟滚动差异视图（四态高亮、差异导航、折叠相同行、忽略空白开关、拖拽打开/替换文件、浅/深主题、编码识别、二进制提示）；目录对比已实现 `scan_directory` 命令（目录 + 文件节点、BLAKE3 哈希缓存、内置忽略清单与计数、空目录与大小写冲突提示）与目录树 / 差异清单视图（四态徽章、筛选芯片、仅显示差异、全部展开 / 折叠、点击文件进入双栏对比或单侧独有文件的单栏预览并返回目录、重新扫描保留展开与选中状态）。界面与功能按 [MVP PRD](docs/prd-mvp.md) 推进。
>
> 仓库：<https://github.com/JinChengShi/PairScope> · 发布：推送 `v*` tag 或手动运行 Release 工作流（Windows NSIS / MSI / 便携 exe + macOS universal dmg）。

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面壳 | Tauri 2（系统 WebView2 / WKWebView） |
| 前端 | React 19 · TypeScript 5.8 · Vite 6 · Tailwind CSS 4（仅布局） |
| 设计系统 | `brand/04-color/tokens.css` 单一来源，颜色 / 圆角 / 字体全部走 `--ps-*` 变量 |
| 状态与列表 | Zustand · `@tanstack/react-virtual` |
| Rust 核心 | `crates/ps-core`（编码 / 换行 / diff）· `ps-fs`（扫描 / 哈希 / 原子写 / 快照）· `ps-sync`（计划 / 执行 / 撤销）· `ps-cli`（测试与基准） |
| 本地存储 | `settings.json` / `recent.json`（tauri-plugin-store）+ 文件系统快照，无数据库 |

详细选型理由见 [技术选型对比报告](docs/tech-selection.md)。

## 环境要求

- Node.js ≥ 20（当前验证：24）· npm
- Rust stable（edition 2021）
- Windows：Visual Studio Build Tools（C++ 桌面开发）+ WebView2 运行时（Win11 自带，Win10 多数已随 Edge 安装）
- macOS（后续）：Xcode Command Line Tools

## 开发

```bash
npm install          # 安装前端依赖
npm run dev          # 仅前端（浏览器预览，http://localhost:1420）
npm run app:dev      # Tauri 桌面开发
npm run build        # tsc --noEmit + vite build

cargo test           # 运行 Rust 核心 crate 的单测（默认不编译 src-tauri）
cargo run --release -p ps-cli -- spike   # M0 技术验证：S1 大文本 diff / S4 编码样本 / S5 同步故障注入
```

## 仓库结构

```
PairScope/
├─ src/                  # 前端（React 19 + TS + Vite）
├─ src-tauri/            # Tauri 2 宿主（命令封装、插件、图标）
├─ crates/
│  ├─ ps-core/           # 纯函数：编码、换行、行切分、diff、hunk
│  ├─ ps-fs/             # 扫描、忽略、BLAKE3、原子写、快照
│  ├─ ps-sync/           # 同步计划、执行、校验、撤销
│  └─ ps-cli/            # 核心 CLI：测试、基准、故障注入
├─ brand/                # 品牌资产（手册、Logo、图标、tokens、预览图）
├─ docs/                 # PRD、技术选型
└─ .github/workflows/    # ci.yml · release.yml
```

## 文档

- [MVP 产品需求文档](docs/prd-mvp.md)
- [技术选型对比报告](docs/tech-selection.md)
- [品牌视觉手册](brand/pairscope-brand-book.html)

## 许可证

[MIT](LICENSE)。字体 Inter、Noto Sans SC、JetBrains Mono 采用 SIL OFL 1.1；第三方组件许可见 `THIRD_PARTY_LICENSES`（M4 前补齐）。
