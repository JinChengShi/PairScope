//! 目录对比扫描：递归遍历两侧、应用忽略清单、BLAKE3 哈希 + 会话级缓存。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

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

/// 会话级哈希缓存：路径 + 大小 + mtime 未变时复用上次哈希。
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
}

fn mtime_secs(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

fn hash_cached(
    path: &Path,
    size: u64,
    mtime_secs: Option<i64>,
    cache: &mut ScanCache,
) -> io::Result<String> {
    let key = (size, mtime_secs.unwrap_or(-1));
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
                let lh = hash_cached(&lf.path, lf.size, lf.mtime_secs, cache)?;
                let rh = hash_cached(&rf.path, rf.size, rf.mtime_secs, cache)?;
                let status = if lf.size == rf.size && lh == rh {
                    EntryStatus::Same
                } else {
                    EntryStatus::Modified
                };
                out.push(DirEntryDiff {
                    rel_path: rel,
                    status,
                    left_size: Some(lf.size),
                    right_size: Some(rf.size),
                    left_hash: Some(lh),
                    right_hash: Some(rh),
                    left_mtime_secs: lf.mtime_secs,
                    right_mtime_secs: rf.mtime_secs,
                });
            }
            (Some(lf), None) => {
                let lh = hash_cached(&lf.path, lf.size, lf.mtime_secs, cache)?;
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
                let rh = hash_cached(&rf.path, rf.size, rf.mtime_secs, cache)?;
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
}

fn parent_of(rel: &str) -> String {
    match rel.rfind('/') {
        Some(idx) => rel[..idx].to_string(),
        None => String::new(),
    }
}

fn walk_tree_side(
    root: &Path,
    ignored: &[&str],
    map: &mut BTreeMap<String, RawNode>,
    ignored_count: &mut usize,
    warnings: &mut Vec<String>,
) {
    fn recurse(
        dir: &Path,
        rel_prefix: &str,
        ignored: &[&str],
        map: &mut BTreeMap<String, RawNode>,
        ignored_count: &mut usize,
        warnings: &mut Vec<String>,
    ) {
        let reader = match fs::read_dir(dir) {
            Ok(r) => r,
            Err(e) => {
                let label = if rel_prefix.is_empty() {
                    "."
                } else {
                    rel_prefix
                };
                warnings.push(format!("无法读取目录 {label}：{e}"));
                return;
            }
        };
        for entry in reader {
            let entry = match entry {
                Ok(e) => e,
                Err(e) => {
                    warnings.push(format!("目录项读取失败：{e}"));
                    continue;
                }
            };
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
            let meta = match fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(e) => {
                    warnings.push(format!("无法访问 {rel}：{e}"));
                    continue;
                }
            };
            let ft = meta.file_type();
            if ft.is_symlink() {
                map.insert(
                    rel,
                    RawNode {
                        kind: NodeKind::Symlink,
                        size: None,
                        mtime_secs: mtime_secs(&meta),
                    },
                );
            } else if ft.is_dir() {
                map.insert(
                    rel.clone(),
                    RawNode {
                        kind: NodeKind::Directory,
                        size: None,
                        mtime_secs: mtime_secs(&meta),
                    },
                );
                recurse(&path, &rel, ignored, map, ignored_count, warnings);
            } else if ft.is_file() {
                map.insert(
                    rel,
                    RawNode {
                        kind: NodeKind::File,
                        size: Some(meta.len()),
                        mtime_secs: mtime_secs(&meta),
                    },
                );
            }
        }
    }

    recurse(root, "", ignored, map, ignored_count, warnings);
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
/// - 两侧同名文件大小相同才计算 BLAKE3，并复用 `cache`。
pub fn scan_tree(
    left_root: &Path,
    right_root: &Path,
    ignored: &[&str],
    cache: &mut ScanCache,
) -> io::Result<DirScanResult> {
    validate_dir(left_root, "左侧")?;
    validate_dir(right_root, "右侧")?;

    let mut left_map = BTreeMap::new();
    let mut right_map = BTreeMap::new();
    let mut ignored_count = 0usize;
    let mut warnings = Vec::new();

    walk_tree_side(
        left_root,
        ignored,
        &mut left_map,
        &mut ignored_count,
        &mut warnings,
    );
    walk_tree_side(
        right_root,
        ignored,
        &mut right_map,
        &mut ignored_count,
        &mut warnings,
    );

    let mut keys: BTreeSet<String> = left_map.keys().cloned().collect();
    keys.extend(right_map.keys().cloned());

    let left_lower: HashMap<String, &String> =
        left_map.keys().map(|k| (k.to_lowercase(), k)).collect();
    let right_lower: HashMap<String, &String> =
        right_map.keys().map(|k| (k.to_lowercase(), k)).collect();

    let mut entries: Vec<DirNode> = Vec::with_capacity(keys.len());
    for rel in keys {
        let parent = parent_of(&rel);
        let name = rel.rsplit('/').next().unwrap_or(rel.as_str()).to_string();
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
                        if lf.size != rf.size {
                            EntryStatus::Modified
                        } else {
                            let lh = hash_cached(
                                &left_root.join(&rel),
                                lf.size.unwrap_or(0),
                                lf.mtime_secs,
                                cache,
                            )?;
                            let rh = hash_cached(
                                &right_root.join(&rel),
                                rf.size.unwrap_or(0),
                                rf.mtime_secs,
                                cache,
                            )?;
                            if lh == rh {
                                EntryStatus::Same
                            } else {
                                EntryStatus::Modified
                            }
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
        write(&left, "src/a.ts", "a");
        write(&right, "src/a.ts", "a");
        write(&left, "src/deep/b.ts", "left");
        write(&right, "src/deep/b.ts", "right");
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
