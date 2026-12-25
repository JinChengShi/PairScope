//! 目录对比扫描：递归遍历两侧、应用忽略清单、BLAKE3 哈希 + 会话级缓存。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::hash::hash_file;
use crate::ignore::is_ignored;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryStatus {
    Same,
    /// 仅左侧存在（相对左侧为「删除」态）
    LeftOnly,
    /// 仅右侧存在（相对右侧为「新增」态）
    RightOnly,
    Modified,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DirEntryDiff {
    pub rel_path: String,
    pub status: EntryStatus,
    pub left_size: Option<u64>,
    pub right_size: Option<u64>,
    pub left_hash: Option<String>,
    pub right_hash: Option<String>,
    pub left_mtime_secs: Option<i64>,
    pub right_mtime_secs: Option<i64>,
}

/// 会话级哈希缓存：路径 + 大小 + mtime（纳秒）未变时复用上次哈希。
#[derive(Debug, Clone, Default)]
pub struct ScanCache {
    entries: HashMap<PathBuf, (u64, i64, String)>,
}

impl ScanCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

#[derive(Debug, Clone)]
struct FileInfo {
    path: PathBuf,
    size: u64,
    mtime_secs: Option<i64>,
    mtime_ns: Option<i64>,
}

fn mtime_secs(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

fn mtime_ns(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i64)
}

/// 不同文件系统的时间戳精度不同（NTFS 100ns、exFAT 10ms、FAT 2s），跨盘拷贝后
/// 同一文件的修改时间常出现亚秒级误差；大小一致且修改时间相差不超过 2 秒、
/// 且至少一侧是粗粒度时间戳（10ms 对齐）时视为同一文件，跳过内容哈希。
/// 这样同一 NTFS 盘内短时间内的真实改动仍会按内容哈希判定。
const MTIME_TOLERANCE_NS: i64 = 2_000_000_000;
const COARSE_MTIME_STEP_NS: i64 = 10_000_000;

fn has_coarse_mtime(ns: i64) -> bool {
    ns.rem_euclid(COARSE_MTIME_STEP_NS) == 0
}

fn same_by_metadata(size_a: u64, mtime_a: Option<i64>, size_b: u64, mtime_b: Option<i64>) -> bool {
    if size_a != size_b {
        return false;
    }
    let now_ns = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0);
    match (mtime_a, mtime_b) {
        (Some(a), Some(b)) => {
            // 刚写入的文件（2 秒内）时间戳可能落在同一时钟刻度内，必须按内容哈希判定。
            if a.max(b) > now_ns.saturating_sub(MTIME_TOLERANCE_NS) {
                return false;
            }
            if a == b {
                return true;
            }
            (a - b).abs() <= MTIME_TOLERANCE_NS && (has_coarse_mtime(a) || has_coarse_mtime(b))
        }
        _ => false,
    }
}

fn hash_cached(
    path: &Path,
    size: u64,
    mtime_ns: Option<i64>,
    cache: &mut ScanCache,
) -> io::Result<String> {
    let key = (size, mtime_ns.unwrap_or(-1));
    if let Some((cached_size, cached_mtime, hash)) = cache.entries.get(path) {
        if *cached_size == key.0 && *cached_mtime == key.1 {
            return Ok(hash.clone());
        }
    }
    let hash = hash_file(path)?;
    cache
        .entries
        .insert(path.to_path_buf(), (key.0, key.1, hash.clone()));
    Ok(hash)
}

fn collect_files(root: &Path, ignored: &[&str]) -> io::Result<BTreeMap<String, FileInfo>> {
    if !root.exists() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!("directory not found: {}", root.display()),
        ));
    }
    let mut map = BTreeMap::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            !is_ignored(&name, ignored)
        })
    {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let rel = entry.path().strip_prefix(root).unwrap_or(entry.path());
        let rel_path = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        map.insert(
            rel_path,
            FileInfo {
                path: entry.path().to_path_buf(),
                size: meta.len(),
                mtime_secs: mtime_secs(&meta),
                mtime_ns: mtime_ns(&meta),
            },
        );
    }
    Ok(map)
}

/// 对比两棵目录，返回按相对路径排序的文件级差异列表（含相同文件）。
pub fn scan_pair(
    left_root: &Path,
    right_root: &Path,
    ignored: &[&str],
    cache: &mut ScanCache,
) -> io::Result<Vec<DirEntryDiff>> {
    let left_files = collect_files(left_root, ignored)?;
    let right_files = collect_files(right_root, ignored)?;

    let mut keys: BTreeSet<String> = left_files.keys().cloned().collect();
    keys.extend(right_files.keys().cloned());

    let mut out = Vec::with_capacity(keys.len());
    for rel in keys {
        let left = left_files.get(&rel);
        let right = right_files.get(&rel);
        match (left, right) {
            (Some(lf), Some(rf)) => {
                let (status, left_hash, right_hash) =
                    if same_by_metadata(lf.size, lf.mtime_ns, rf.size, rf.mtime_ns) {
                        (EntryStatus::Same, None, None)
                    } else {
                        let lh = hash_cached(&lf.path, lf.size, lf.mtime_ns, cache)?;
                        let rh = hash_cached(&rf.path, rf.size, rf.mtime_ns, cache)?;
                        let status = if lf.size == rf.size && lh == rh {
                            EntryStatus::Same
                        } else {
                            EntryStatus::Modified
                        };
                        (status, Some(lh), Some(rh))
                    };
                out.push(DirEntryDiff {
                    rel_path: rel,
                    status,
                    left_size: Some(lf.size),
                    right_size: Some(rf.size),
                    left_hash,
                    right_hash,
                    left_mtime_secs: lf.mtime_secs,
                    right_mtime_secs: rf.mtime_secs,
                });
            }
            (Some(lf), None) => {
                let lh = hash_cached(&lf.path, lf.size, lf.mtime_ns, cache)?;
                out.push(DirEntryDiff {
                    rel_path: rel,
                    status: EntryStatus::LeftOnly,
                    left_size: Some(lf.size),
                    right_size: None,
                    left_hash: Some(lh),
                    right_hash: None,
                    left_mtime_secs: lf.mtime_secs,
                    right_mtime_secs: None,
                });
            }
            (None, Some(rf)) => {
                let rh = hash_cached(&rf.path, rf.size, rf.mtime_ns, cache)?;
                out.push(DirEntryDiff {
                    rel_path: rel,
                    status: EntryStatus::RightOnly,
                    left_size: None,
                    right_size: Some(rf.size),
                    left_hash: None,
                    right_hash: Some(rh),
                    left_mtime_secs: None,
                    right_mtime_secs: rf.mtime_secs,
                });
            }
            (None, None) => {}
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeKind {
    Directory,
    File,
    Symlink,
}

/// 目录对比中的单个节点（目录或文件），`rel_path` 使用 `/` 分隔。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirNode {
    pub rel_path: String,
    pub name: String,
    pub parent: String,
    pub kind: NodeKind,
    pub status: EntryStatus,
    pub left_size: Option<u64>,
    pub right_size: Option<u64>,
    pub left_mtime_secs: Option<i64>,
    pub right_mtime_secs: Option<i64>,
    /// Windows 下仅大小写不同的同名条目提示（不自动合并）。
    pub case_conflict: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DirStats {
    pub added: usize,
    pub deleted: usize,
    pub modified: usize,
    pub same: usize,
    pub total: usize,
    pub ignored: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirScanResult {
    pub entries: Vec<DirNode>,
    pub stats: DirStats,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
struct RawNode {
    kind: NodeKind,
    size: Option<u64>,
    mtime_secs: Option<i64>,
    mtime_ns: Option<i64>,
}

/// 大小相同但修改时间不同、需要计算哈希才能判定状态的同名文件对。
struct HashJob {
    entry_idx: usize,
    left: (PathBuf, u64, Option<i64>),
    right: (PathBuf, u64, Option<i64>),
}

fn cache_key(size: u64, mtime_ns: Option<i64>) -> (u64, i64) {
    (size, mtime_ns.unwrap_or(-1))
}

fn cached_hash(cache: &ScanCache, path: &Path, size: u64, mtime_ns: Option<i64>) -> Option<String> {
    let key = cache_key(size, mtime_ns);
    cache.entries.get(path).and_then(|(s, m, hash)| {
        if *s == key.0 && *m == key.1 {
            Some(hash.clone())
        } else {
            None
        }
    })
}

fn cancelled_error() -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, "扫描已取消")
}

/// 并行计算一批待判定文件的哈希（命中缓存直接复用），回填文件节点的状态。
///
/// 进度回调参数为 `(已处理文件数, 待哈希文件总数)`；每批之间检查取消标记。
fn resolve_hash_jobs(
    entries: &mut [DirNode],
    jobs: &[HashJob],
    cache: &mut ScanCache,
    warnings: &mut Vec<String>,
    on_progress: &mut dyn FnMut(usize, usize),
    is_cancelled: &dyn Fn() -> bool,
) -> io::Result<()> {
    let mut missing: BTreeMap<PathBuf, (u64, i64)> = BTreeMap::new();
    for job in jobs {
        for (path, size, mtime) in [&job.left, &job.right] {
            if cached_hash(cache, path, *size, *mtime).is_none() {
                let key = cache_key(*size, *mtime);
                missing.entry(path.clone()).or_insert(key);
            }
        }
    }

    let items: Vec<(PathBuf, u64, i64)> = missing
        .into_iter()
        .map(|(path, (size, mtime))| (path, size, mtime))
        .collect();
    let total = items.len();
    on_progress(0, total);
    if total > 0 {
        // 机械硬盘上过多并发读会互相抢占磁头，限制并行度
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
            .min(4);
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .build()
            .map_err(|e| io::Error::other(e.to_string()))?;
        let mut done = 0usize;
        for chunk in items.chunks(4) {
            if is_cancelled() {
                return Err(cancelled_error());
            }
            let hashed: Vec<(PathBuf, u64, i64, io::Result<String>)> = pool.install(|| {
                chunk
                    .par_iter()
                    .map(|(path, size, mtime)| {
                        let result = hash_file(path);
                        (path.clone(), *size, *mtime, result)
                    })
                    .collect()
            });
            for (path, size, mtime, result) in hashed {
                match result {
                    Ok(hash) => {
                        cache.entries.insert(path, (size, mtime, hash));
                    }
                    Err(e) => {
                        warnings.push(format!("无法读取文件计算哈希 {}：{e}", path.display()));
                    }
                }
                done += 1;
            }
            on_progress(done, total);
        }
    }
    if is_cancelled() {
        return Err(cancelled_error());
    }

    for job in jobs {
        let left = cached_hash(cache, &job.left.0, job.left.1, job.left.2);
        let right = cached_hash(cache, &job.right.0, job.right.1, job.right.2);
        if let (Some(lh), Some(rh)) = (left, right) {
            if lh == rh {
                entries[job.entry_idx].status = EntryStatus::Same;
            }
        }
    }
    Ok(())
}

fn parent_of(rel: &str) -> String {
    match rel.rfind('/') {
        Some(idx) => rel[..idx].to_string(),
        None => String::new(),
    }
}

#[allow(clippy::too_many_arguments)]
fn walk_tree_side(
    root: &Path,
    ignored: &[&str],
    map: &mut BTreeMap<String, RawNode>,
    ignored_count: &mut usize,
    warnings: &mut Vec<String>,
    discovered: &mut usize,
    on_progress: &mut dyn FnMut(usize, usize),
    is_cancelled: &dyn Fn() -> bool,
) -> io::Result<()> {
    #[allow(clippy::too_many_arguments)]
    fn recurse(
        dir: &Path,
        rel_prefix: &str,
        ignored: &[&str],
        map: &mut BTreeMap<String, RawNode>,
        ignored_count: &mut usize,
        warnings: &mut Vec<String>,
        discovered: &mut usize,
        on_progress: &mut dyn FnMut(usize, usize),
        is_cancelled: &dyn Fn() -> bool,
    ) -> io::Result<()> {
        let reader = match fs::read_dir(dir) {
            Ok(r) => r,
            Err(e) => {
                let label = if rel_prefix.is_empty() {
                    "."
                } else {
                    rel_prefix
                };
                warnings.push(format!("无法读取目录 {label}：{e}"));
                return Ok(());
            }
        };
        for entry in reader {
            if is_cancelled() {
                return Err(cancelled_error());
            }
            let entry = match entry {
                Ok(e) => e,
                Err(e) => {
                    warnings.push(format!("目录项读取失败：{e}"));
                    continue;
                }
            };
            *discovered += 1;
            if (*discovered).is_multiple_of(256) {
                on_progress(*discovered, 0);
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if is_ignored(&name, ignored) {
                *ignored_count += 1;
                continue;
            }
            let rel = if rel_prefix.is_empty() {
                name.clone()
            } else {
                format!("{rel_prefix}/{name}")
            };
            let path = entry.path();
            let ft = match entry.file_type() {
                Ok(ft) => ft,
                Err(e) => {
                    warnings.push(format!("无法访问 {rel}：{e}"));
                    continue;
                }
            };
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(e) => {
                    warnings.push(format!("无法访问 {rel}：{e}"));
                    continue;
                }
            };
            if ft.is_symlink() {
                map.insert(
                    rel,
                    RawNode {
                        kind: NodeKind::Symlink,
                        size: None,
                        mtime_secs: mtime_secs(&meta),
                        mtime_ns: mtime_ns(&meta),
                    },
                );
            } else if ft.is_dir() {
                map.insert(
                    rel.clone(),
                    RawNode {
                        kind: NodeKind::Directory,
                        size: None,
                        mtime_secs: mtime_secs(&meta),
                        mtime_ns: mtime_ns(&meta),
                    },
                );
                recurse(
                    &path,
                    &rel,
                    ignored,
                    map,
                    ignored_count,
                    warnings,
                    discovered,
                    on_progress,
                    is_cancelled,
                )?;
            } else if ft.is_file() {
                map.insert(
                    rel,
                    RawNode {
                        kind: NodeKind::File,
                        size: Some(meta.len()),
                        mtime_secs: mtime_secs(&meta),
                        mtime_ns: mtime_ns(&meta),
                    },
                );
            }
        }
        Ok(())
    }

    recurse(
        root,
        "",
        ignored,
        map,
        ignored_count,
        warnings,
        discovered,
        on_progress,
        is_cancelled,
    )
}

fn validate_dir(root: &Path, label: &str) -> io::Result<()> {
    let meta = fs::metadata(root).map_err(|e| {
        io::Error::new(
            io::ErrorKind::NotFound,
            format!("{label}目录无法访问：{}（{e}）", root.display()),
        )
    })?;
    if !meta.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{label}路径不是文件夹：{}", root.display()),
        ));
    }
    Ok(())
}

/// 递归扫描两侧目录，构建包含目录节点与文件节点的镜像差异列表。
///
/// - 不跟随符号链接（以 `Symlink` 节点呈现）；
/// - 忽略清单命中的条目整棵跳过并计入 `stats.ignored`；
/// - 无权限目录记录到 `warnings` 后跳过，不中断扫描；
/// - 仅一侧存在的空目录也会作为新增 / 删除节点保留；
/// - 两侧同名文件大小与修改时间均一致时直接判为相同（跳过哈希）；
/// - 仅大小相同、修改时间不同才并行计算 BLAKE3 判定内容，并复用 `cache`。
pub fn scan_tree(
    left_root: &Path,
    right_root: &Path,
    ignored: &[&str],
    cache: &mut ScanCache,
) -> io::Result<DirScanResult> {
    scan_tree_controlled(left_root, right_root, ignored, cache, |_, _| {}, || false)
}

/// 与 [`scan_tree`] 相同，额外提供进度回调与取消检查。
///
/// 进度回调参数为 `(processed, total)`：
/// - `total == 0` 表示正在遍历目录，`processed` 为已发现条目数；
/// - `total > 0` 表示正在校验文件内容，`processed / total` 为已哈希 / 待哈希文件数。
///
/// 取消时返回 `ErrorKind::Interrupted`。
pub fn scan_tree_controlled(
    left_root: &Path,
    right_root: &Path,
    ignored: &[&str],
    cache: &mut ScanCache,
    mut on_progress: impl FnMut(usize, usize),
    is_cancelled: impl Fn() -> bool,
) -> io::Result<DirScanResult> {
    validate_dir(left_root, "左侧")?;
    validate_dir(right_root, "右侧")?;

    let mut left_map = BTreeMap::new();
    let mut right_map = BTreeMap::new();
    let mut ignored_count = 0usize;
    let mut warnings = Vec::new();
    let mut discovered = 0usize;

    walk_tree_side(
        left_root,
        ignored,
        &mut left_map,
        &mut ignored_count,
        &mut warnings,
        &mut discovered,
        &mut on_progress,
        &is_cancelled,
    )?;
    walk_tree_side(
        right_root,
        ignored,
        &mut right_map,
        &mut ignored_count,
        &mut warnings,
        &mut discovered,
        &mut on_progress,
        &is_cancelled,
    )?;
    on_progress(discovered, 0);

    let mut keys: BTreeSet<String> = left_map.keys().cloned().collect();
    keys.extend(right_map.keys().cloned());

    let left_lower: HashMap<String, &String> =
        left_map.keys().map(|k| (k.to_lowercase(), k)).collect();
    let right_lower: HashMap<String, &String> =
        right_map.keys().map(|k| (k.to_lowercase(), k)).collect();

    let mut entries: Vec<DirNode> = Vec::with_capacity(keys.len());
    let mut hash_jobs: Vec<HashJob> = Vec::new();
    for rel in keys {
        if is_cancelled() {
            return Err(cancelled_error());
        }
        let parent = parent_of(&rel);
        let name = rel.rsplit('/').next().unwrap_or(rel.as_str()).to_string();
        let entry_idx = entries.len();
        match (left_map.get(&rel), right_map.get(&rel)) {
            (Some(lf), Some(rf)) => {
                let kind = match (lf.kind, rf.kind) {
                    (NodeKind::Directory, NodeKind::Directory) => NodeKind::Directory,
                    (NodeKind::Symlink, _) | (_, NodeKind::Symlink) => NodeKind::Symlink,
                    _ => NodeKind::File,
                };
                let status = match (lf.kind, rf.kind) {
                    (NodeKind::Directory, NodeKind::Directory) => EntryStatus::Same,
                    (NodeKind::Symlink, NodeKind::Symlink) => EntryStatus::Same,
                    (NodeKind::File, NodeKind::File) => {
                        let left_size = lf.size.unwrap_or(0);
                        let right_size = rf.size.unwrap_or(0);
                        if same_by_metadata(left_size, lf.mtime_ns, right_size, rf.mtime_ns) {
                            // 大小与修改时间都一致：直接判为相同，避免读取大文件算哈希
                            EntryStatus::Same
                        } else if lf.size != rf.size {
                            EntryStatus::Modified
                        } else {
                            hash_jobs.push(HashJob {
                                entry_idx,
                                left: (left_root.join(&rel), left_size, lf.mtime_ns),
                                right: (right_root.join(&rel), right_size, rf.mtime_ns),
                            });
                            EntryStatus::Modified
                        }
                    }
                    _ => EntryStatus::Modified,
                };
                entries.push(DirNode {
                    rel_path: rel,
                    name,
                    parent,
                    kind,
                    status,
                    left_size: lf.size,
                    right_size: rf.size,
                    left_mtime_secs: lf.mtime_secs,
                    right_mtime_secs: rf.mtime_secs,
                    case_conflict: false,
                });
            }
            (Some(lf), None) => {
                let conflict = cfg!(windows) && right_lower.contains_key(&rel.to_lowercase());
                entries.push(DirNode {
                    rel_path: rel,
                    name,
                    parent,
                    kind: lf.kind,
                    status: EntryStatus::LeftOnly,
                    left_size: lf.size,
                    right_size: None,
                    left_mtime_secs: lf.mtime_secs,
                    right_mtime_secs: None,
                    case_conflict: conflict,
                });
            }
            (None, Some(rf)) => {
                let conflict = cfg!(windows) && left_lower.contains_key(&rel.to_lowercase());
                entries.push(DirNode {
                    rel_path: rel,
                    name,
                    parent,
                    kind: rf.kind,
                    status: EntryStatus::RightOnly,
                    left_size: None,
                    right_size: rf.size,
                    left_mtime_secs: None,
                    right_mtime_secs: rf.mtime_secs,
                    case_conflict: conflict,
                });
            }
            (None, None) => {}
        }
    }

    if !hash_jobs.is_empty() {
        resolve_hash_jobs(
            &mut entries,
            &hash_jobs,
            cache,
            &mut warnings,
            &mut on_progress,
            &is_cancelled,
        )?;
    }

    // 子项有差异的目录标记为修改态（子项已按路径排在父项之后，倒序或集合传播均可）。
    let mut dirty_dirs: BTreeSet<String> = BTreeSet::new();
    for node in &entries {
        if node.status == EntryStatus::Same {
            continue;
        }
        let mut current = node.parent.as_str();
        while !current.is_empty() {
            if !dirty_dirs.insert(current.to_string()) {
                break;
            }
            current = match current.rfind('/') {
                Some(idx) => &current[..idx],
                None => "",
            };
        }
    }
    let mut stats = DirStats {
        ignored: ignored_count,
        ..DirStats::default()
    };
    for node in &mut entries {
        if node.kind == NodeKind::Directory
            && node.status == EntryStatus::Same
            && dirty_dirs.contains(&node.rel_path)
        {
            node.status = EntryStatus::Modified;
        }
        match node.status {
            EntryStatus::Same => stats.same += 1,
            EntryStatus::LeftOnly => stats.deleted += 1,
            EntryStatus::RightOnly => stats.added += 1,
            EntryStatus::Modified => stats.modified += 1,
        }
    }
    stats.total = entries.len();
    Ok(DirScanResult {
        entries,
        stats,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, rel: &str, content: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    /// 把文件修改时间设为 N 秒前，用于模拟内容确实被修改过的文件。
    fn age_file(path: &Path, secs_ago: u64) {
        let time = std::time::SystemTime::now() - std::time::Duration::from_secs(secs_ago);
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }

    #[test]
    fn classifies_same_modified_left_only_right_only() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left");
        let right = dir.path().join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();

        write(&left, "same.txt", "identical");
        write(&right, "same.txt", "identical");
        write(&left, "changed.txt", "old");
        write(&right, "changed.txt", "new");
        age_file(&left.join("changed.txt"), 100);
        write(&left, "only-left.txt", "L");
        write(&right, "only-right.txt", "R");
        write(&left, "node_modules/pkg/index.js", "ignored");
        write(&right, "node_modules/pkg/index.js", "ignored");

        let mut cache = ScanCache::new();
        let entries = scan_pair(&left, &right, crate::ignore::DEFAULT_IGNORED, &mut cache).unwrap();

        let find = |name: &str| entries.iter().find(|e| e.rel_path == name).unwrap();
        assert_eq!(find("same.txt").status, EntryStatus::Same);
        assert_eq!(find("changed.txt").status, EntryStatus::Modified);
        assert_eq!(find("only-left.txt").status, EntryStatus::LeftOnly);
        assert_eq!(find("only-right.txt").status, EntryStatus::RightOnly);
        assert!(entries.iter().all(|e| !e.rel_path.contains("node_modules")));

        // 第二次扫描命中缓存
        let entries2 =
            scan_pair(&left, &right, crate::ignore::DEFAULT_IGNORED, &mut cache).unwrap();
        assert_eq!(entries, entries2);
        assert!(!cache.is_empty());
    }

    #[test]
    fn scan_tree_builds_directories_empty_dirs_and_status() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left");
        let right = dir.path().join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();

        write(&left, "same.txt", "identical");
        write(&right, "same.txt", "identical");
        write(&left, "changed.txt", "old");
        write(&right, "changed.txt", "new");
        age_file(&left.join("changed.txt"), 100);
        write(&left, "src/a.ts", "a");
        write(&right, "src/a.ts", "a");
        write(&left, "src/deep/b.ts", "left");
        write(&right, "src/deep/b.ts", "right");
        age_file(&left.join("src/deep/b.ts"), 100);
        write(&left, "docs/same.md", "doc");
        write(&right, "docs/same.md", "doc");
        write(&right, "only-right.txt", "R");
        fs::create_dir_all(left.join("empty-left")).unwrap();
        fs::create_dir_all(right.join("empty-both")).unwrap();
        fs::create_dir_all(left.join("empty-both")).unwrap();
        write(&left, "node_modules/pkg/index.js", "ignored");
        write(&right, ".DS_Store", "ignored");

        let mut cache = ScanCache::new();
        let result = scan_tree(&left, &right, crate::ignore::DEFAULT_IGNORED, &mut cache).unwrap();
        let find = |name: &str| result.entries.iter().find(|e| e.rel_path == name).unwrap();

        assert_eq!(find("same.txt").status, EntryStatus::Same);
        assert_eq!(find("changed.txt").status, EntryStatus::Modified);
        assert_eq!(find("only-right.txt").status, EntryStatus::RightOnly);
        assert_eq!(find("empty-left").status, EntryStatus::LeftOnly);
        assert_eq!(find("empty-left").kind, NodeKind::Directory);
        assert_eq!(find("empty-both").status, EntryStatus::Same);
        assert_eq!(find("src").status, EntryStatus::Modified);
        assert_eq!(find("src/a.ts").status, EntryStatus::Same);
        assert_eq!(find("src/deep").status, EntryStatus::Modified);
        assert_eq!(find("src/deep/b.ts").status, EntryStatus::Modified);
        assert_eq!(find("docs").status, EntryStatus::Same);
        assert!(result
            .entries
            .iter()
            .all(|e| !e.rel_path.contains("node_modules")));
        assert!(result.entries.iter().all(|e| e.rel_path != ".DS_Store"));
        assert_eq!(result.stats.ignored, 2);
        assert_eq!(result.stats.added, 1);
        assert_eq!(result.stats.deleted, 1);
        assert_eq!(result.stats.modified, 4);
        assert_eq!(result.stats.total, result.entries.len());
        assert!(result.warnings.is_empty());

        // 同一缓存二次扫描应得到一致结果
        let second = scan_tree(&left, &right, crate::ignore::DEFAULT_IGNORED, &mut cache).unwrap();
        assert_eq!(result, second);
    }

    #[test]
    fn scan_tree_fast_path_skips_hash_and_mtime_diff_uses_hash() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left");
        let right = dir.path().join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        let now = std::time::SystemTime::now();
        let set_mtime = |path: &Path, secs_ago: u64| {
            let time = now - std::time::Duration::from_secs(secs_ago);
            fs::OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(time)
                .unwrap();
        };
        let set_mtime_at = |path: &Path, ns: i64| {
            let time = UNIX_EPOCH + std::time::Duration::from_nanos(ns as u64);
            fs::OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(time)
                .unwrap();
        };

        // 大小与修改时间一致：即使内容不同也走快速路径直接判为相同
        write(&left, "quick.txt", "aaaa");
        write(&right, "quick.txt", "bbbb");
        set_mtime(&left.join("quick.txt"), 1000);
        set_mtime(&right.join("quick.txt"), 1000);

        // 跨文件系统亚秒级误差（如 NTFS 与 exFAT）：粗粒度时间戳且 2 秒内同样走快速路径
        write(&left, "fat.txt", "aaaa");
        write(&right, "fat.txt", "bbbb");
        let coarse_base = 1_700_000_000_000_000_000i64;
        set_mtime_at(&left.join("fat.txt"), coarse_base);
        set_mtime_at(&right.join("fat.txt"), coarse_base + 550_000_000);

        // 大小相同、修改时间不同：需要哈希，内容相同判为相同
        write(&left, "same-content.txt", "same");
        write(&right, "same-content.txt", "same");
        set_mtime(&left.join("same-content.txt"), 2000);
        set_mtime(&right.join("same-content.txt"), 1000);

        // 大小相同、修改时间不同：需要哈希，内容不同判为修改
        write(&left, "modified.txt", "old!");
        write(&right, "modified.txt", "new!");
        set_mtime(&left.join("modified.txt"), 2000);
        set_mtime(&right.join("modified.txt"), 1000);

        let mut cache = ScanCache::new();
        let result = scan_tree(&left, &right, &[], &mut cache).unwrap();
        let status = |name: &str| {
            result
                .entries
                .iter()
                .find(|e| e.rel_path == name)
                .unwrap()
                .status
        };
        assert_eq!(status("quick.txt"), EntryStatus::Same);
        assert_eq!(status("fat.txt"), EntryStatus::Same);
        assert_eq!(status("same-content.txt"), EntryStatus::Same);
        assert_eq!(status("modified.txt"), EntryStatus::Modified);
        assert!(cache.entries.keys().all(|p| !p.ends_with("quick.txt")));
        assert!(cache.entries.keys().all(|p| !p.ends_with("fat.txt")));
    }

    #[test]
    fn controlled_scan_reports_progress_and_honors_cancel() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left");
        let right = dir.path().join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        write(&left, "a.txt", "a");
        write(&right, "a.txt", "a");
        write(&left, "b.txt", "b");
        write(&right, "c.txt", "c");

        let mut progress = Vec::new();
        let mut cache = ScanCache::new();
        let result = scan_tree_controlled(
            &left,
            &right,
            &[],
            &mut cache,
            |p, t| progress.push((p, t)),
            || false,
        )
        .unwrap();
        assert_eq!(result.stats.total, 3);
        assert!(progress.iter().any(|(_, total)| *total == 0));

        let mut cache = ScanCache::new();
        let err =
            scan_tree_controlled(&left, &right, &[], &mut cache, |_, _| {}, || true).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::Interrupted);
    }

    #[test]
    fn scan_tree_rejects_missing_or_non_directory_roots() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("left");
        fs::create_dir_all(&left).unwrap();
        let file = dir.path().join("a.txt");
        fs::write(&file, "x").unwrap();
        let mut cache = ScanCache::new();
        assert!(scan_tree(&file, &left, &[], &mut cache).is_err());
        assert!(scan_tree(&left, &dir.path().join("missing"), &[], &mut cache).is_err());
    }
}
