//! PairScope Tauri 2 宿主：窗口、插件与 IPC 命令封装。
//! 核心 diff / 编码逻辑位于 crates/ps-core，这里只做文件读取、会话状态与分页返回。

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use ps_core::{detect_and_decode, detect_newline, diff_lines, is_binary, split_lines, DecodedText, DiffResult, DiffRow, DiffStats, Hunk};
use serde::Serialize;
use tauri::{Manager, State};

/// 内存中最多保留的对比结果数量（超出按时间淘汰最旧的）。
const MAX_STORED_DIFFS: usize = 8;
/// 单页最大行数。
const MAX_PAGE_LIMIT: usize = 2000;

#[derive(Default)]
struct DiffStore {
    next_id: u64,
    order: VecDeque<String>,
    entries: HashMap<String, DiffResult>,
}

struct AppState {
    diffs: Mutex<DiffStore>,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiffPage {
    diff_id: String,
    offset: usize,
    rows: Vec<DiffRow>,
    total_rows: usize,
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

/// 对比两个文本文件：在后台线程执行编码检测、行切分与行级 diff，结果存入会话缓存。
#[tauri::command]
async fn compare_files(
    left_path: String,
    right_path: String,
    state: State<'_, AppState>,
) -> Result<CompareSummary, String> {
    let (left_meta, left_decoded) = read_file_meta(Path::new(&left_path), "左侧")?;
    let (right_meta, right_decoded) = read_file_meta(Path::new(&right_path), "右侧")?;

    let binary = left_meta.is_binary || right_meta.is_binary;
    let result = if binary {
        DiffResult {
            rows: Vec::new(),
            hunks: Vec::new(),
            stats: DiffStats::default(),
        }
    } else {
        let left_lines = split_lines(left_decoded.as_ref().map(|d| d.text.as_str()).unwrap_or(""));
        let right_lines = split_lines(right_decoded.as_ref().map(|d| d.text.as_str()).unwrap_or(""));
        diff_lines(&left_lines, &right_lines)
    };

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
        stats: result.stats.clone(),
        hunks: result.hunks.clone(),
        total_rows: result.rows.len(),
        binary,
    };
    store.entries.insert(diff_id.clone(), result);
    store.order.push_back(diff_id);
    while store.order.len() > MAX_STORED_DIFFS {
        if let Some(old) = store.order.pop_front() {
            store.entries.remove(&old);
        }
    }
    Ok(summary)
}

/// 分页读取对比结果（每页最多 2000 行），供前端虚拟列表按需加载。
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
    let total = diff.rows.len();
    let start = offset.min(total);
    let end = (start + limit).min(total);
    Ok(DiffPage {
        diff_id,
        offset: start,
        rows: diff.rows[start..end].to_vec(),
        total_rows: total,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            diffs: Mutex::new(DiffStore::default()),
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
            get_diff_page
        ])
        .run(tauri::generate_context!())
        .expect("error while running PairScope");
}
