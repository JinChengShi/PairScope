//! PairScope Tauri 2 宿主：窗口、插件与 IPC 命令封装。
//! 核心 diff / 编码 / 折叠逻辑位于 crates/ps-core，这里只做文件读取、会话状态与分页返回。

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use ps_core::{
    build_view, detect_and_decode, detect_newline, diff_lines_with, encode_text, find_fold_spans,
    is_binary, remap_hunks, split_lines, DecodedText, DiffOptions, DiffRow, DiffStats, EncodingId,
    FoldSpan, Hunk, RowKind, ViewItem, FOLD_SAME_THRESHOLD,
};
use ps_fs::{
    atomic_copy, atomic_write, scan_tree_controlled, set_mtime, DirEntryDiff, DirNode, DirScanResult,
    NodeKind, ScanCache,
};
use ps_sync::{
    build_plan, execute_plan, undo_snapshot, Direction, SyncOptions, SyncReport, UndoReport,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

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

/// 最近一次目录扫描结果（供批量同步生成计划使用）。
struct DirScanCache {
    left_root: String,
    right_root: String,
    files: Vec<DirNode>,
}

/// 单文件修改（编辑保存 / 整文件覆盖 / 差异块复制）的撤销记录。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileUndoInfo {
    id: String,
    target_path: String,
    description: String,
    had_backup: bool,
    timestamp: u64,
}

struct FileUndoRecord {
    info: FileUndoInfo,
    backup_path: Option<PathBuf>,
    original_mtime_secs: Option<i64>,
}

static FILE_UNDO_SEQ: AtomicU64 = AtomicU64::new(0);

struct AppState {
    diffs: Mutex<DiffStore>,
    /// 目录扫描的哈希缓存（路径 + 大小 + mtime 未变时复用）。
    dir_cache: Arc<Mutex<ScanCache>>,
    /// 当前进行中的目录扫描取消标记；新扫描开始时会取消上一次。
    scan_cancel: Arc<Mutex<Option<Arc<AtomicBool>>>>,
    /// 最近一次目录扫描得到的文件节点，用于生成同步计划。
    dir_scan: Arc<Mutex<Option<DirScanCache>>>,
    /// 文件修改撤销栈（后进先出）。
    file_undo: Arc<Mutex<Vec<FileUndoRecord>>>,
}

/// 目录扫描进度事件负载：`total == 0` 表示遍历发现条目阶段。
#[derive(Clone, Serialize)]
struct ScanProgressPayload {
    processed: usize,
    total: usize,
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
    ignore_case: Option<bool>,
    state: State<'_, AppState>,
) -> Result<CompareSummary, String> {
    let (left_meta, left_decoded) = read_file_meta(Path::new(&left_path), "左侧")?;
    let (right_meta, right_decoded) = read_file_meta(Path::new(&right_path), "右侧")?;

    let binary = left_meta.is_binary || right_meta.is_binary;
    let options = DiffOptions {
        ignore_whitespace: ignore_whitespace.unwrap_or(false),
        ignore_case: ignore_case.unwrap_or(false),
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
/// 扫描在阻塞线程池执行，期间通过 `scan_progress` 事件推送进度，可用 `cancel_scan` 取消。
#[tauri::command]
async fn scan_directory(
    app: AppHandle,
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
    let cache = Arc::clone(&state.dir_cache);
    let cancel_slot = Arc::clone(&state.scan_cancel);
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = cancel_slot
            .lock()
            .map_err(|_| "内部状态不可用，请重试".to_string())?;
        if let Some(previous) = slot.replace(Arc::clone(&cancel)) {
            previous.store(true, Ordering::Relaxed);
        }
    }

    let task_cancel = Arc::clone(&cancel);
    let cache_left = left_path.clone();
    let cache_right = right_path.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let ignored_refs: Vec<&str> = ignored_owned.iter().map(|s| s.as_str()).collect();
        let mut cache_guard = cache
            .lock()
            .map_err(|_| "内部状态不可用，请重试".to_string())?;
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_millis(200);
        let outcome = scan_tree_controlled(
            Path::new(&left_path),
            Path::new(&right_path),
            &ignored_refs,
            &mut cache_guard,
            |processed, total| {
                let now = std::time::Instant::now();
                let finished = total > 0 && processed == total;
                if finished || now.duration_since(last_emit).as_millis() >= 100 {
                    last_emit = now;
                    let _ = app.emit(
                        "scan_progress",
                        ScanProgressPayload { processed, total },
                    );
                }
            },
            || task_cancel.load(Ordering::Relaxed),
        );
        outcome.map_err(|e| {
            if e.kind() == std::io::ErrorKind::Interrupted {
                "扫描已取消".to_string()
            } else {
                e.to_string()
            }
        })
    })
    .await
    .map_err(|e| e.to_string())??;

    if let Ok(mut guard) = state.dir_scan.lock() {
        *guard = Some(DirScanCache {
            left_root: cache_left,
            right_root: cache_right,
            files: result
                .entries
                .iter()
                .filter(|node| node.kind == NodeKind::File)
                .cloned()
                .collect(),
        });
    }
    Ok(result)
}

/// 单个差异块复制：把当前差异块在源侧的内容写入目标文件（替换/插入/删除对应行）。
#[tauri::command]
fn copy_hunk(
    app: AppHandle,
    diff_id: String,
    hunk_index: usize,
    direction: String,
    target_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let left_to_right = match direction.as_str() {
        "left_to_right" => true,
        "right_to_left" => false,
        _ => return Err("无效的复制方向".to_string()),
    };
    let (rows_slice, prev_target_line) = {
        let store = state
            .diffs
            .lock()
            .map_err(|_| "内部状态不可用，请重试".to_string())?;
        let diff = store
            .entries
            .get(&diff_id)
            .ok_or_else(|| "对比结果已过期，请重新对比".to_string())?;
        let hunk = diff
            .base_hunks
            .get(hunk_index)
            .ok_or_else(|| "差异块不存在，请重新对比".to_string())?;
        let end = hunk.end.min(diff.rows.len().saturating_sub(1));
        if hunk.start > end {
            return Err("差异块为空".to_string());
        }
        let slice = diff.rows[hunk.start..=end].to_vec();
        let prev = diff.rows[..hunk.start].iter().rev().find_map(|row| {
            if left_to_right {
                row.right_line
            } else {
                row.left_line
            }
        });
        (slice, prev)
    };

    let mut source_lines: Vec<String> = Vec::new();
    let mut target_min: Option<usize> = None;
    let mut target_max: Option<usize> = None;
    for row in &rows_slice {
        let (src_text, tgt_line) = if left_to_right {
            (&row.left, row.right_line)
        } else {
            (&row.right, row.left_line)
        };
        if let Some(text) = src_text {
            source_lines.push(text.clone());
        }
        if let Some(line) = tgt_line {
            target_min = Some(target_min.map_or(line, |m| m.min(line)));
            target_max = Some(target_max.map_or(line, |m| m.max(line)));
        }
    }
    let (del_start, del_end) = match (target_min, target_max) {
        (Some(min), Some(max)) => (min.saturating_sub(1), max),
        _ => {
            let at = prev_target_line.unwrap_or(0);
            (at, at)
        }
    };

    let bytes = fs::read(&target_path).map_err(|e| format!("目标文件读取失败：{e}"))?;
    if is_binary(&bytes) {
        return Err("二进制文件不支持差异块复制".to_string());
    }
    let decoded = detect_and_decode(&bytes);
    let newline_label = detect_newline(&decoded.text).label();
    let trailing_newline = decoded.text.ends_with('\n') || decoded.text.ends_with('\r');
    let mut target_lines = split_lines(&decoded.text);
    if del_start > target_lines.len() || del_end > target_lines.len() || del_start > del_end {
        return Err("目标文件内容已变化，请重新对比后再试".to_string());
    }
    target_lines.splice(del_start..del_end, source_lines);
    let sep = match newline_label {
        "CRLF" => "\r\n",
        "CR" => "\r",
        _ => "\n",
    };
    let mut text = target_lines.join(sep);
    if trailing_newline && !target_lines.is_empty() {
        text.push_str(sep);
    }
    let encoded = encode_text(&text, decoded.encoding)?;
    let target = Path::new(&target_path);
    let description = if left_to_right {
        "差异块复制到右侧"
    } else {
        "差异块复制到左侧"
    };
    let (info, backup_path, mtime) = prepare_file_undo(&app, target, description)?;
    if let Err(e) = atomic_write(target, &encoded) {
        cleanup_pending_backup(&backup_path);
        return Err(format!("写入失败：{e}"));
    }
    commit_file_undo(&state, info, backup_path, mtime);
    Ok(())
}

const BINARY_ROW_SIZE: usize = 16;
const BINARY_DIFF_SCAN_CAP: usize = 5000;
const BINARY_SCAN_CHUNK_ROWS: usize = 4096;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BinaryDiffInfo {
    total_rows: u64,
    row_size: usize,
    diff_rows: Vec<u64>,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BinaryDiffRow {
    offset: u64,
    left: Vec<u8>,
    right: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BinaryDiffPage {
    rows: Vec<BinaryDiffRow>,
}

fn read_up_to(file: &mut fs::File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        match file.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => total += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(total)
}

/// 二进制对比概览：按 16 字节一行扫描两侧差异行，返回差异行号（最多 5000 处）。
#[tauri::command]
fn binary_diff_info(left_path: String, right_path: String) -> Result<BinaryDiffInfo, String> {
    let mut left = fs::File::open(&left_path).map_err(|e| format!("左侧文件无法读取：{e}"))?;
    let mut right = fs::File::open(&right_path).map_err(|e| format!("右侧文件无法读取：{e}"))?;
    let left_size = left.metadata().map_err(|e| e.to_string())?.len();
    let right_size = right.metadata().map_err(|e| e.to_string())?.len();
    let total_rows = left_size.max(right_size).div_ceil(BINARY_ROW_SIZE as u64);
    let chunk_bytes = BINARY_SCAN_CHUNK_ROWS * BINARY_ROW_SIZE;
    let mut left_buf = vec![0u8; chunk_bytes];
    let mut right_buf = vec![0u8; chunk_bytes];
    let mut diff_rows: Vec<u64> = Vec::new();
    let mut truncated = false;
    let mut row_base = 0u64;

    loop {
        let left_len = read_up_to(&mut left, &mut left_buf).map_err(|e| e.to_string())?;
        let right_len = read_up_to(&mut right, &mut right_buf).map_err(|e| e.to_string())?;
        if left_len == 0 && right_len == 0 {
            break;
        }
        let rows = left_len.max(right_len).div_ceil(BINARY_ROW_SIZE);
        for i in 0..rows {
            let start = i * BINARY_ROW_SIZE;
            let left_end = left_len.min(start + BINARY_ROW_SIZE);
            let right_end = right_len.min(start + BINARY_ROW_SIZE);
            let left_slice: &[u8] = if start < left_end {
                &left_buf[start..left_end]
            } else {
                &[]
            };
            let right_slice: &[u8] = if start < right_end {
                &right_buf[start..right_end]
            } else {
                &[]
            };
            if left_slice != right_slice {
                diff_rows.push(row_base + i as u64);
                if diff_rows.len() >= BINARY_DIFF_SCAN_CAP {
                    truncated = true;
                    break;
                }
            }
        }
        if truncated {
            break;
        }
        row_base += rows as u64;
    }

    Ok(BinaryDiffInfo {
        total_rows,
        row_size: BINARY_ROW_SIZE,
        diff_rows,
        truncated,
    })
}

/// 读取二进制对比的指定行区间（每行 16 字节，按需分页）。
#[tauri::command]
fn binary_diff_page(
    left_path: String,
    right_path: String,
    row_offset: u64,
    limit: u32,
) -> Result<BinaryDiffPage, String> {
    let limit = limit.clamp(1, 512) as usize;
    let mut left = fs::File::open(&left_path).map_err(|e| format!("左侧文件无法读取：{e}"))?;
    let mut right = fs::File::open(&right_path).map_err(|e| format!("右侧文件无法读取：{e}"))?;
    let left_size = left.metadata().map_err(|e| e.to_string())?.len();
    let right_size = right.metadata().map_err(|e| e.to_string())?.len();
    let total_rows = left_size.max(right_size).div_ceil(BINARY_ROW_SIZE as u64);
    let start_row = row_offset.min(total_rows);
    let end_row = (start_row + limit as u64).min(total_rows);
    let row_count = (end_row - start_row) as usize;
    if row_count == 0 {
        return Ok(BinaryDiffPage { rows: Vec::new() });
    }
    let start_byte = start_row * BINARY_ROW_SIZE as u64;
    let want = row_count * BINARY_ROW_SIZE;
    let mut left_buf = vec![0u8; want];
    let mut right_buf = vec![0u8; want];
    let left_len = if start_byte < left_size {
        left.seek(SeekFrom::Start(start_byte))
            .map_err(|e| e.to_string())?;
        read_up_to(&mut left, &mut left_buf).map_err(|e| e.to_string())?
    } else {
        0
    };
    let right_len = if start_byte < right_size {
        right
            .seek(SeekFrom::Start(start_byte))
            .map_err(|e| e.to_string())?;
        read_up_to(&mut right, &mut right_buf).map_err(|e| e.to_string())?
    } else {
        0
    };
    let mut rows = Vec::with_capacity(row_count);
    for i in 0..row_count {
        let s = i * BINARY_ROW_SIZE;
        let left_end = left_len.min(s + BINARY_ROW_SIZE);
        let right_end = right_len.min(s + BINARY_ROW_SIZE);
        rows.push(BinaryDiffRow {
            offset: start_byte + s as u64,
            left: if s < left_end {
                left_buf[s..left_end].to_vec()
            } else {
                Vec::new()
            },
            right: if s < right_end {
                right_buf[s..right_end].to_vec()
            } else {
                Vec::new()
            },
        });
    }
    Ok(BinaryDiffPage { rows })
}

/// 写出对比报告（HTML 文本，原子写入）。
#[tauri::command]
fn write_report(path: String, content: String) -> Result<(), String> {
    atomic_write(Path::new(&path), content.as_bytes()).map_err(|e| format!("写入报告失败：{e}"))
}

/// 取消当前正在进行的目录扫描（扫描命令会返回「扫描已取消」）。
#[tauri::command]
fn cancel_scan(state: State<'_, AppState>) -> Result<(), String> {
    let slot = state
        .scan_cancel
        .lock()
        .map_err(|_| "内部状态不可用，请重试".to_string())?;
    if let Some(flag) = slot.as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// 可编辑文本文件的内容与格式信息。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EditableFile {
    path: String,
    text: String,
    encoding: String,
    newline: String,
    size: u64,
}

/// 内置编辑器的单文件大小上限。
const MAX_EDIT_BYTES: u64 = 5 * 1024 * 1024;

/// 把文本换行统一后再按目标换行风格还原，避免 textarea 把 CRLF 变成 LF。
fn apply_newline_style(text: &str, newline: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    match newline {
        "CRLF" => normalized.replace('\n', "\r\n"),
        "CR" => normalized.replace('\n', "\r"),
        _ => normalized,
    }
}

/// 读取文本文件供内置编辑器编辑；二进制或超过上限的文件返回错误。
#[tauri::command]
fn read_file_for_edit(path: String) -> Result<EditableFile, String> {
    let p = Path::new(&path);
    let meta = fs::metadata(p).map_err(|e| format!("文件无法访问：{e}"))?;
    if !meta.is_file() {
        return Err("只能编辑文件".to_string());
    }
    if meta.len() > MAX_EDIT_BYTES {
        return Err(format!(
            "文件超过 {} MB，暂不支持内置编辑",
            MAX_EDIT_BYTES / 1024 / 1024
        ));
    }
    let bytes = fs::read(p).map_err(|e| format!("文件读取失败：{e}"))?;
    if is_binary(&bytes) {
        return Err("二进制文件不支持内置编辑".to_string());
    }
    let decoded = detect_and_decode(&bytes);
    Ok(EditableFile {
        path,
        newline: detect_newline(&decoded.text).label().to_string(),
        encoding: decoded.encoding.label().to_string(),
        text: decoded.text,
        size: meta.len(),
    })
}

/// 修改文件前准备撤销记录：复制目标原内容到应用数据目录的 file-undo 下。
fn prepare_file_undo(
    app: &AppHandle,
    target: &Path,
    description: &str,
) -> Result<(FileUndoInfo, Option<PathBuf>, Option<i64>), String> {
    let now = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let seq = FILE_UNDO_SEQ.fetch_add(1, Ordering::Relaxed);
    let id = format!("undo-{}-{}-{}", now.as_millis(), std::process::id(), seq);
    let mut backup_path = None;
    let mut original_mtime_secs = None;
    if target.is_file() {
        let meta = fs::metadata(target).map_err(|e| format!("读取目标文件信息失败：{e}"))?;
        original_mtime_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64);
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法定位应用数据目录：{e}"))?
            .join("file-undo");
        fs::create_dir_all(&dir).map_err(|e| format!("创建备份目录失败：{e}"))?;
        let dest = dir.join(format!("{id}.bak"));
        fs::copy(target, &dest).map_err(|e| format!("创建备份失败：{e}"))?;
        backup_path = Some(dest);
    }
    let info = FileUndoInfo {
        id,
        target_path: target.display().to_string(),
        description: description.to_string(),
        had_backup: backup_path.is_some(),
        timestamp: now.as_secs(),
    };
    Ok((info, backup_path, original_mtime_secs))
}

fn commit_file_undo(
    state: &AppState,
    info: FileUndoInfo,
    backup_path: Option<PathBuf>,
    original_mtime_secs: Option<i64>,
) {
    if let Ok(mut stack) = state.file_undo.lock() {
        stack.push(FileUndoRecord {
            info,
            backup_path,
            original_mtime_secs,
        });
    }
}

fn cleanup_pending_backup(backup_path: &Option<PathBuf>) {
    if let Some(path) = backup_path {
        let _ = fs::remove_file(path);
    }
}

/// 获取最近一次可撤销的文件修改信息。
#[tauri::command]
fn file_undo_latest(state: State<'_, AppState>) -> Result<Option<FileUndoInfo>, String> {
    let stack = state
        .file_undo
        .lock()
        .map_err(|_| "内部状态不可用，请重试".to_string())?;
    Ok(stack.last().map(|record| record.info.clone()))
}

/// 撤销最近一次文件修改：恢复备份内容，或移除本次新建的文件。
#[tauri::command]
fn undo_file_change(state: State<'_, AppState>) -> Result<FileUndoInfo, String> {
    let record = {
        let mut stack = state
            .file_undo
            .lock()
            .map_err(|_| "内部状态不可用，请重试".to_string())?;
        stack
            .pop()
            .ok_or_else(|| "没有可撤销的文件修改".to_string())?
    };
    let target = Path::new(&record.info.target_path);
    match &record.backup_path {
        Some(backup) => {
            let bytes = fs::read(backup).map_err(|e| format!("读取备份失败：{e}"))?;
            atomic_write(target, &bytes).map_err(|e| format!("撤销写入失败：{e}"))?;
            let _ = set_mtime(target, record.original_mtime_secs);
            let _ = fs::remove_file(backup);
        }
        None => {
            if target.exists() {
                fs::remove_file(target).map_err(|e| format!("移除新建文件失败：{e}"))?;
            }
        }
    }
    Ok(record.info)
}

/// 保存内置编辑器内容：按原编码与换行风格编码后原子写回（写前自动备份，可撤销）。
#[tauri::command]
fn save_file_text(
    app: AppHandle,
    path: String,
    text: String,
    encoding: Option<String>,
    newline: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let encoding = encoding
        .as_deref()
        .and_then(EncodingId::from_label)
        .unwrap_or(EncodingId::Utf8);
    let newline = newline.as_deref().unwrap_or("LF");
    let normalized = apply_newline_style(&text, newline);
    let bytes = encode_text(&normalized, encoding)?;
    let target = Path::new(&path);
    let (info, backup_path, mtime) = prepare_file_undo(&app, target, "编辑内容")?;
    if let Err(e) = atomic_write(target, &bytes) {
        cleanup_pending_backup(&backup_path);
        return Err(format!("保存失败：{e}"));
    }
    commit_file_undo(&state, info, backup_path, mtime);
    Ok(())
}

/// 用源文件覆盖目标文件（流式原子写入，保留源文件修改时间；写前自动备份，可撤销）。
#[tauri::command]
fn overwrite_file(
    app: AppHandle,
    source: String,
    target: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let src = Path::new(&source);
    let dst = Path::new(&target);
    let meta = fs::metadata(src).map_err(|e| format!("源文件无法访问：{e}"))?;
    if !meta.is_file() {
        return Err("源路径不是文件".to_string());
    }
    if src == dst {
        return Err("源文件与目标文件相同".to_string());
    }
    if dst.is_dir() {
        return Err("目标路径是一个文件夹".to_string());
    }
    let (info, backup_path, mtime) = prepare_file_undo(&app, dst, "整文件覆盖")?;
    if let Err(e) = atomic_copy(src, dst) {
        cleanup_pending_backup(&backup_path);
        return Err(format!("覆盖失败：{e}"));
    }
    commit_file_undo(&state, info, backup_path, mtime);
    Ok(())
}

fn parse_sync_direction(direction: &str) -> Result<Direction, String> {
    match direction {
        "left_to_right" => Ok(Direction::LeftToRight),
        "right_to_left" => Ok(Direction::RightToLeft),
        _ => Err("无效的同步方向".to_string()),
    }
}

fn node_to_entry(node: &DirNode) -> DirEntryDiff {
    DirEntryDiff {
        rel_path: node.rel_path.clone(),
        status: node.status,
        left_size: node.left_size,
        right_size: node.right_size,
        left_hash: None,
        right_hash: None,
        left_mtime_secs: node.left_mtime_secs,
        right_mtime_secs: node.right_mtime_secs,
    }
}

/// 批量同步：按最近一次目录扫描结果与勾选项生成计划，先快照再原子写入。
#[tauri::command]
fn sync_execute(
    app: AppHandle,
    direction: String,
    mirror: bool,
    delete_mode: bool,
    selected: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<SyncReport, String> {
    let dir = parse_sync_direction(&direction)?;
    let (left_root, right_root, files) = {
        let guard = state
            .dir_scan
            .lock()
            .map_err(|_| "内部状态不可用，请重试".to_string())?;
        let cache = guard.as_ref().ok_or_else(|| "请先扫描目录后再同步".to_string())?;
        (
            cache.left_root.clone(),
            cache.right_root.clone(),
            cache.files.clone(),
        )
    };
    let entries: Vec<DirEntryDiff> = files.iter().map(node_to_entry).collect();
    let selected_set = selected.map(|list| list.into_iter().collect::<BTreeSet<String>>());
    let plan = build_plan(&entries, dir, mirror, delete_mode, selected_set.as_ref());
    if plan.action_count() == 0 {
        return Err("没有需要同步的文件".to_string());
    }

    let (source_root, target_root) = if dir.is_left_to_right() {
        (left_root.as_str(), right_root.as_str())
    } else {
        (right_root.as_str(), left_root.as_str())
    };
    let source_path = Path::new(source_root);
    let target_path = Path::new(target_root);
    if !source_path.is_dir() || !target_path.is_dir() {
        return Err("源目录或目标目录不存在，请重新扫描后再试".to_string());
    }

    let snapshots_root = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录：{e}"))?
        .join("snapshots");
    let millis = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let snapshot_id = format!("sync-{millis}-{}", std::process::id());
    let options = SyncOptions::new(snapshots_root, snapshot_id);
    execute_plan(&plan, source_path, target_path, &options).map_err(|e| e.to_string())
}

/// 依据同步快照撤销上一次同步：恢复被覆盖/删除的文件，移除本次新建的文件。
#[tauri::command]
fn sync_undo(snapshot_dir: String, target_root: String) -> Result<UndoReport, String> {
    let target = Path::new(&target_root);
    if !target.is_dir() {
        return Err("目标目录不存在或已被移动".to_string());
    }
    let snapshot = Path::new(&snapshot_dir);
    if !snapshot.is_dir() {
        return Err("同步快照不存在或已被清理".to_string());
    }
    undo_snapshot(snapshot, target).map_err(|e| e.to_string())
}

/// 在系统文件管理器中打开文件所在目录，并选中该文件。
#[tauri::command]
fn reveal_in_folder(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err(format!("文件不存在：{path}"));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("explorer.exe");
        cmd.raw_arg(format!("/select,\"{path}\""));
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开资源管理器：{e}"))
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开访达：{e}"))
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let parent = target
            .parent()
            .ok_or_else(|| "无法获取所在目录".to_string())?;
        std::process::Command::new("xdg-open")
            .arg(parent)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开文件管理器：{e}"))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            diffs: Mutex::new(DiffStore::default()),
            dir_cache: Arc::new(Mutex::new(ScanCache::new())),
            scan_cancel: Arc::new(Mutex::new(None)),
            dir_scan: Arc::new(Mutex::new(None)),
            file_undo: Arc::new(Mutex::new(Vec::new())),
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
            cancel_scan,
            reveal_in_folder,
            read_file_for_edit,
            save_file_text,
            overwrite_file,
            copy_hunk,
            binary_diff_info,
            binary_diff_page,
            write_report,
            file_undo_latest,
            undo_file_change,
            sync_execute,
            sync_undo,
            preview_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running PairScope");
}
