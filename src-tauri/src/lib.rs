//! PairScope Tauri 2 宿主：窗口、插件与 IPC 命令封装。
//! 核心 diff / 编码 / 折叠逻辑位于 crates/ps-core，这里只做文件读取、会话状态与分页返回。

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use ps_core::{
    build_view, detect_and_decode, detect_newline, diff_lines_with, find_fold_spans, is_binary, remap_hunks,
    split_lines, DecodedText, DiffOptions, DiffRow, DiffStats, FoldSpan, Hunk, RowKind, ViewItem,
    FOLD_SAME_THRESHOLD,
};
use ps_fs::{scan_tree, DirScanResult, ScanCache};
use serde::Serialize;
use tauri::{Manager, State};

/// 内存中最多保留的对比结果数量（超出按时间淘汰最旧的）。
const MAX_STORED_DIFFS: usize = 8;
/// 单页最大行数。
const MAX_PAGE_LIMIT: usize = 2000;

struct StoredDiff {
    /// 原始展开行（含全部相同行），折叠只影响视图。
    rows: Vec<DiffRow>,
    base_hunks: Vec<Hunk>,
    folds: Vec<FoldSpan>,
    expanded: BTreeSet<usize>,
    view: Vec<ViewItem>,
    hunks: Vec<Hunk>,
}

impl StoredDiff {
    fn new(rows: Vec<DiffRow>, base_hunks: Vec<Hunk>) -> Self {
        let folds = find_fold_spans(&rows, FOLD_SAME_THRESHOLD);
        let mut stored = Self {
            rows,
            base_hunks,
            folds,
            expanded: BTreeSet::new(),
            view: Vec::new(),
            hunks: Vec::new(),
        };
        stored.rebuild();
        stored
    }

    fn rebuild(&mut self) {
        let (view, orig_to_view) = build_view(self.rows.len(), &self.folds, &self.expanded);
        self.view = view;
        self.hunks = remap_hunks(&self.base_hunks, &orig_to_view);
    }
}

#[derive(Default)]
struct DiffStore {
    next_id: u64,
    order: VecDeque<String>,
    entries: HashMap<String, StoredDiff>,
}

struct AppState {
    diffs: Mutex<DiffStore>,
    /// 目录扫描的哈希缓存（路径 + 大小 + mtime 未变时复用）。
    dir_cache: Mutex<ScanCache>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    name: &'static str,
    version: &'static str,
    license: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileMeta {
    path: String,
    name: String,
    size: u64,
    modified_unix: Option<u64>,
    encoding: String,
    newline: String,
    is_binary: bool,
    had_errors: bool,
    line_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TargetInfo {
    side: String,
    path: String,
    name: String,
    kind: &'static str,
    size: Option<u64>,
    modified_unix: Option<u64>,
    encoding: Option<String>,
    newline: Option<String>,
    is_binary: bool,
    had_errors: bool,
    line_count: usize,
}

/// 单侧独有文件的单栏预览结果；`kind` 为 `text` / `binary` / `too_large`。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SinglePreview {
    side: String,
    meta: FileMeta,
    kind: &'static str,
    lines: Vec<String>,
    total_lines: usize,
}

/// 单栏预览的大小上限：超过后只返回元信息（避免把超大文件读入内存）。
const MAX_SINGLE_PREVIEW_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CompareSummary {
    diff_id: String,
    left: FileMeta,
    right: FileMeta,
    stats: DiffStats,
    hunks: Vec<Hunk>,
    total_rows: usize,
    binary: bool,
}

/// 返回给前端的视图行：普通差异行或折叠条（kind = "fold"）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayRow {
    kind: &'static str,
    left_line: Option<usize>,
    right_line: Option<usize>,
    left: Option<String>,
    right: Option<String>,
    fold_id: Option<usize>,
    hidden_count: Option<usize>,
    fold_expanded: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiffPage {
    diff_id: String,
    offset: usize,
    rows: Vec<DisplayRow>,
    total_rows: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FoldToggle {
    fold_id: usize,
    expanded: bool,
    total_rows: usize,
    hunks: Vec<Hunk>,
}

fn modified_unix(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
}

fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

fn row_kind_str(kind: RowKind) -> &'static str {
    match kind {
        RowKind::Same => "same",
        RowKind::Added => "added",
        RowKind::Deleted => "deleted",
        RowKind::Modified => "modified",
    }
}

fn display_row(diff: &StoredDiff, item: ViewItem) -> DisplayRow {
    match item {
        ViewItem::Row(index) => {
            let row = &diff.rows[index];
            DisplayRow {
                kind: row_kind_str(row.kind),
                left_line: row.left_line,
                right_line: row.right_line,
                left: row.left.clone(),
                right: row.right.clone(),
                fold_id: None,
                hidden_count: None,
                fold_expanded: None,
            }
        }
        ViewItem::Fold {
            fold_id,
            span,
            expanded,
        } => DisplayRow {
            kind: "fold",
            left_line: None,
            right_line: None,
            left: None,
            right: None,
            fold_id: Some(fold_id),
            hidden_count: Some(span.len),
            fold_expanded: Some(expanded),
        },
    }
}

fn read_file_meta(path: &Path, side_label: &str) -> Result<(FileMeta, Option<DecodedText>), String> {
    let meta = fs::metadata(path).map_err(|e| format!("{side_label}路径无法访问：{e}"))?;
    if !meta.is_file() {
        return Err(format!("{side_label}选择的是文件夹，文件对比需要两个文件"));
    }
    let bytes = fs::read(path).map_err(|e| format!("{side_label}文件读取失败：{e}"))?;
    let name = file_name_of(path);

    if is_binary(&bytes) {
        let file_meta = FileMeta {
            path: path.display().to_string(),
            name,
            size: meta.len(),
            modified_unix: modified_unix(&meta),
            encoding: "Binary".into(),
            newline: "None".into(),
            is_binary: true,
            had_errors: false,
            line_count: 0,
        };
        return Ok((file_meta, None));
    }

    let decoded = detect_and_decode(&bytes);
    let newline = detect_newline(&decoded.text).label().to_string();
    let line_count = split_lines(&decoded.text).len();
    let file_meta = FileMeta {
        path: path.display().to_string(),
        name,
        size: meta.len(),
        modified_unix: modified_unix(&meta),
        encoding: decoded.encoding.label().to_string(),
        newline,
        is_binary: false,
        had_errors: decoded.had_errors,
        line_count,
    };
    Ok((file_meta, Some(decoded)))
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: "PairScope 对镜",
        version: env!("CARGO_PKG_VERSION"),
        license: "MIT",
    }
}

/// 打开并检视单个目标（文件或目录）的元信息。
#[tauri::command]
fn open_target(side: String, path: String) -> Result<TargetInfo, String> {
    let p = Path::new(&path);
    let meta = fs::metadata(p).map_err(|e| format!("路径无法访问：{e}"))?;
    let name = file_name_of(p);

    if meta.is_dir() {
        return Ok(TargetInfo {
            side,
            path,
            name,
            kind: "directory",
            size: None,
            modified_unix: modified_unix(&meta),
            encoding: None,
            newline: None,
            is_binary: false,
            had_errors: false,
            line_count: 0,
        });
    }

    let (file_meta, _) = read_file_meta(p, "所选")?;
    Ok(TargetInfo {
        side,
        path: file_meta.path,
        name: file_meta.name,
        kind: "file",
        size: Some(file_meta.size),
        modified_unix: file_meta.modified_unix,
        encoding: Some(file_meta.encoding),
        newline: Some(file_meta.newline),
        is_binary: file_meta.is_binary,
        had_errors: file_meta.had_errors,
        line_count: file_meta.line_count,
    })
}

/// 读取单侧独有文件用于单栏预览；二进制或超过上限的文件只返回元信息。
#[tauri::command]
fn preview_file(side: String, path: String) -> Result<SinglePreview, String> {
    let p = Path::new(&path);
    let meta = fs::metadata(p).map_err(|e| format!("文件无法访问：{e}"))?;
    if !meta.is_file() {
        return Err("单栏预览仅支持文件".to_string());
    }
    if meta.len() > MAX_SINGLE_PREVIEW_BYTES {
        return Ok(SinglePreview {
            side,
            meta: FileMeta {
                path: path.clone(),
                name: file_name_of(p),
                size: meta.len(),
                modified_unix: modified_unix(&meta),
                encoding: "未知".into(),
                newline: "None".into(),
                is_binary: false,
                had_errors: false,
                line_count: 0,
            },
            kind: "too_large",
            lines: Vec::new(),
            total_lines: 0,
        });
    }
    let (file_meta, decoded) = read_file_meta(p, "预览")?;
    if file_meta.is_binary {
        return Ok(SinglePreview {
            side,
            meta: file_meta,
            kind: "binary",
            lines: Vec::new(),
            total_lines: 0,
        });
    }
    let text = decoded.map(|d| d.text).unwrap_or_default();
    let lines = split_lines(&text);
    let total_lines = lines.len();
    Ok(SinglePreview {
        side,
        meta: file_meta,
        kind: "text",
        lines,
        total_lines,
    })
}

/// 对比两个文本文件：编码检测、行切分、行级 diff（可选忽略空白）、折叠视图构建，
/// 结果存入会话缓存。返回的 hunks / totalRows 已处于初始折叠视图坐标。
#[tauri::command]
async fn compare_files(
    left_path: String,
    right_path: String,
    ignore_whitespace: Option<bool>,
    state: State<'_, AppState>,
) -> Result<CompareSummary, String> {
    let (left_meta, left_decoded) = read_file_meta(Path::new(&left_path), "左侧")?;
    let (right_meta, right_decoded) = read_file_meta(Path::new(&right_path), "右侧")?;

    let binary = left_meta.is_binary || right_meta.is_binary;
    let options = DiffOptions {
        ignore_whitespace: ignore_whitespace.unwrap_or(false),
    };
    let result = if binary {
        ps_core::DiffResult {
            rows: Vec::new(),
            hunks: Vec::new(),
            stats: DiffStats::default(),
        }
    } else {
        let left_lines = split_lines(left_decoded.as_ref().map(|d| d.text.as_str()).unwrap_or(""));
        let right_lines = split_lines(right_decoded.as_ref().map(|d| d.text.as_str()).unwrap_or(""));
        diff_lines_with(&left_lines, &right_lines, options)
    };

    let ps_core::DiffResult { rows, hunks, stats } = result;
    let stored = StoredDiff::new(rows, hunks);

    let mut store = state
        .diffs
        .lock()
        .map_err(|_| "内部状态不可用，请重试".to_string())?;
    store.next_id += 1;
    let diff_id = format!("diff-{}", store.next_id);
    let summary = CompareSummary {
        diff_id: diff_id.clone(),
        left: left_meta,
        right: right_meta,
        stats,
        hunks: stored.hunks.clone(),
        total_rows: stored.view.len(),
        binary,
    };
    store.entries.insert(diff_id.clone(), stored);
    store.order.push_back(diff_id);
    while store.order.len() > MAX_STORED_DIFFS {
        if let Some(old) = store.order.pop_front() {
            store.entries.remove(&old);
        }
    }
    Ok(summary)
}

/// 分页读取折叠视图（每页最多 2000 项），供前端虚拟列表按需加载。
#[tauri::command]
fn get_diff_page(
    diff_id: String,
    offset: usize,
    limit: usize,
    state: State<'_, AppState>,
) -> Result<DiffPage, String> {
    let store = state
        .diffs
        .lock()
        .map_err(|_| "内部状态不可用，请重试".to_string())?;
    let diff = store
        .entries
        .get(&diff_id)
        .ok_or_else(|| "对比结果已过期，请重新对比".to_string())?;
    let limit = limit.clamp(1, MAX_PAGE_LIMIT);
    let total = diff.view.len();
    let start = offset.min(total);
    let end = (start + limit).min(total);
    let rows = (&diff.view[start..end])
        .iter()
        .map(|item| display_row(diff, *item))
        .collect();
    Ok(DiffPage {
        diff_id,
        offset: start,
        rows,
        total_rows: total,
    })
}

/// 展开 / 收起某个相同行折叠区，返回新的视图总行数与重映射后的 hunks。
#[tauri::command]
fn toggle_fold(
    diff_id: String,
    fold_id: usize,
    expanded: bool,
    state: State<'_, AppState>,
) -> Result<FoldToggle, String> {
    let mut store = state
        .diffs
        .lock()
        .map_err(|_| "内部状态不可用，请重试".to_string())?;
    let diff = store
        .entries
        .get_mut(&diff_id)
        .ok_or_else(|| "对比结果已过期，请重新对比".to_string())?;
    if fold_id >= diff.folds.len() {
        return Err("折叠区不存在".to_string());
    }
    if expanded {
        diff.expanded.insert(fold_id);
    } else {
        diff.expanded.remove(&fold_id);
    }
    diff.rebuild();
    Ok(FoldToggle {
        fold_id,
        expanded,
        total_rows: diff.view.len(),
        hunks: diff.hunks.clone(),
    })
}

/// 扫描两侧目录并构建镜像差异树（目录 + 文件节点、四态、忽略计数、权限告警）。
#[tauri::command]
async fn scan_directory(
    left_path: String,
    right_path: String,
    use_ignore: Option<bool>,
    state: State<'_, AppState>,
) -> Result<DirScanResult, String> {
    let ignored_owned: Vec<String> = if use_ignore.unwrap_or(true) {
        ps_fs::DEFAULT_IGNORED
            .iter()
            .map(|s| (*s).to_string())
            .collect()
    } else {
        Vec::new()
    };
    let ignored_refs: Vec<&str> = ignored_owned.iter().map(|s| s.as_str()).collect();
    let mut cache = state
        .dir_cache
        .lock()
        .map_err(|_| "内部状态不可用，请重试".to_string())?;
    scan_tree(
        Path::new(&left_path),
        Path::new(&right_path),
        &ignored_refs,
        &mut cache,
    )
    .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            diffs: Mutex::new(DiffStore::default()),
            dir_cache: Mutex::new(ScanCache::new()),
        })
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            app_info,
            open_target,
            compare_files,
            get_diff_page,
            toggle_fold,
            scan_directory,
            preview_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running PairScope");
}
