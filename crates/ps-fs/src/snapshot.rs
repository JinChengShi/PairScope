//! 快照：同步前备份目标文件，写入 manifest.json，校验副本哈希。

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::atomic::{atomic_write, unix_now};
use crate::hash::{hash_bytes, hash_file};

pub const MANIFEST_FILE: &str = "manifest.json";
pub const FILES_DIR: &str = "files";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotItem {
    /// "copy"（目标原本不存在）| "overwrite" | "delete"
    pub action: String,
    pub rel_path: String,
    /// 相对快照目录的备份路径（如 files/a/b.txt）；copy 为 None。
    pub backup_rel: Option<String>,
    pub original_hash: Option<String>,
    pub original_size: Option<u64>,
    pub original_mtime_secs: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotManifest {
    pub id: String,
    pub direction: String,
    pub target_root: String,
    pub created_unix: u64,
    pub items: Vec<SnapshotItem>,
}

pub fn snapshot_dir(base: &Path, id: &str) -> PathBuf {
    base.join(id)
}

/// 创建快照目录并写入初始 manifest（不含备份项时用于占位）。
pub fn create_snapshot(
    base: &Path,
    id: &str,
    direction: &str,
    target_root: &Path,
    items: Vec<SnapshotItem>,
) -> io::Result<(PathBuf, SnapshotManifest)> {
    let dir = snapshot_dir(base, id);
    if dir.exists() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("snapshot already exists: {}", dir.display()),
        ));
    }
    fs::create_dir_all(dir.join(FILES_DIR))?;
    let manifest = SnapshotManifest {
        id: id.to_owned(),
        direction: direction.to_owned(),
        target_root: target_root.display().to_string(),
        created_unix: unix_now(),
        items,
    };
    write_manifest(&dir, &manifest)?;
    Ok((dir, manifest))
}

pub fn write_manifest(dir: &Path, manifest: &SnapshotManifest) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    atomic_write(&dir.join(MANIFEST_FILE), &bytes)
}

pub fn read_manifest(dir: &Path) -> io::Result<SnapshotManifest> {
    let bytes = fs::read(dir.join(MANIFEST_FILE))?;
    serde_json::from_slice(&bytes).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

/// 备份目标文件到快照目录，并校验副本哈希与原件一致。
pub fn backup_target_file(
    snapshot_dir: &Path,
    rel_path: &str,
    target_file: &Path,
) -> io::Result<SnapshotItem> {
    let bytes = fs::read(target_file)?;
    let original_hash = hash_bytes(&bytes);
    let meta = fs::metadata(target_file)?;
    let original_mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64);

    let backup_rel = format!("{FILES_DIR}/{rel_path}");
    let backup_path = snapshot_dir.join(&backup_rel);
    atomic_write(&backup_path, &bytes)?;
    let verified = hash_file(&backup_path)?;
    if verified != original_hash {
        return Err(io::Error::other("snapshot backup hash mismatch"));
    }
    Ok(SnapshotItem {
        action: String::new(),
        rel_path: rel_path.to_owned(),
        backup_rel: Some(backup_rel),
        original_hash: Some(original_hash),
        original_size: Some(meta.len()),
        original_mtime_secs,
    })
}

pub fn backup_path_for(snapshot_dir: &Path, item: &SnapshotItem) -> Option<PathBuf> {
    item.backup_rel.as_ref().map(|rel| snapshot_dir.join(rel))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_and_manifest_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let target_root = dir.path().join("target");
        fs::create_dir_all(target_root.join("sub")).unwrap();
        fs::write(target_root.join("sub/a.txt"), b"original content").unwrap();

        let snap_root = dir.path().join("snapshots");
        let (snap_dir, mut manifest) =
            create_snapshot(&snap_root, "snap-1", "left_to_right", &target_root, vec![]).unwrap();
        let mut item =
            backup_target_file(&snap_dir, "sub/a.txt", &target_root.join("sub/a.txt")).unwrap();
        item.action = "overwrite".into();
        assert_eq!(
            fs::read(snap_dir.join(item.backup_rel.clone().unwrap())).unwrap(),
            b"original content"
        );
        manifest.items.push(item);
        write_manifest(&snap_dir, &manifest).unwrap();

        let loaded = read_manifest(&snap_dir).unwrap();
        assert_eq!(loaded.id, "snap-1");
        assert_eq!(loaded.items.len(), 1);
        assert!(loaded.items[0].original_hash.is_some());
    }
}
