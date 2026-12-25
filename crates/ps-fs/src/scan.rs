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
}
