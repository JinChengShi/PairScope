//! 撤销同步：依据快照 manifest 逆序恢复被覆盖 / 删除的文件，移除本次新建的文件并校验哈希。

use std::fs;
use std::path::Path;

use ps_fs::{atomic_write, hash_file, read_manifest, set_mtime};
use serde::{Deserialize, Serialize};

use crate::SyncError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UndoItem {
    pub rel_path: String,
    pub action: String,
    pub ok: bool,
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UndoReport {
    pub restored: usize,
    pub removed: usize,
    pub failed: usize,
    pub items: Vec<UndoItem>,
}

pub fn undo_snapshot(snapshot_dir: &Path, target_root: &Path) -> Result<UndoReport, SyncError> {
    let manifest =
        read_manifest(snapshot_dir).map_err(|e| SyncError::InvalidManifest(e.to_string()))?;

    let mut restored = 0;
    let mut removed = 0;
    let mut failed = 0;
    let mut out: Vec<UndoItem> = Vec::new();

    for item in manifest.items.iter().rev() {
        let target_path = target_root.join(&item.rel_path);
        match item.action.as_str() {
            "copy" => {
                if !target_path.exists() {
                    out.push(UndoItem {
                        rel_path: item.rel_path.clone(),
                        action: "remove_created".into(),
                        ok: true,
                        message: Some("already absent".into()),
                    });
                    continue;
                }
                match fs::remove_file(&target_path) {
                    Ok(_) => {
                        removed += 1;
                        out.push(UndoItem {
                            rel_path: item.rel_path.clone(),
                            action: "remove_created".into(),
                            ok: true,
                            message: None,
                        });
                    }
                    Err(e) => {
                        failed += 1;
                        out.push(UndoItem {
                            rel_path: item.rel_path.clone(),
                            action: "remove_created".into(),
                            ok: false,
                            message: Some(format!("remove failed: {e}")),
                        });
                    }
                }
            }
            "overwrite" | "delete" => {
                let backup_rel = match &item.backup_rel {
                    Some(rel) => rel,
                    None => {
                        failed += 1;
                        out.push(UndoItem {
                            rel_path: item.rel_path.clone(),
                            action: "restore".into(),
                            ok: false,
                            message: Some("snapshot backup missing".into()),
                        });
                        continue;
                    }
                };
                let backup_path = snapshot_dir.join(backup_rel);
                let data = match fs::read(&backup_path) {
                    Ok(d) => d,
                    Err(e) => {
                        failed += 1;
                        out.push(UndoItem {
                            rel_path: item.rel_path.clone(),
                            action: "restore".into(),
                            ok: false,
                            message: Some(format!("read backup failed: {e}")),
                        });
                        continue;
                    }
                };
                if let Err(e) = atomic_write(&target_path, &data) {
                    failed += 1;
                    out.push(UndoItem {
                        rel_path: item.rel_path.clone(),
                        action: "restore".into(),
                        ok: false,
                        message: Some(format!("restore write failed: {e}")),
                    });
                    continue;
                }
                let _ = set_mtime(&target_path, item.original_mtime_secs);
                let actual = hash_file(&target_path).unwrap_or_default();
                let ok = item
                    .original_hash
                    .as_deref()
                    .map(|expected| expected == actual)
                    .unwrap_or(true);
                if ok {
                    restored += 1;
                    out.push(UndoItem {
                        rel_path: item.rel_path.clone(),
                        action: "restore".into(),
                        ok: true,
                        message: None,
                    });
                } else {
                    failed += 1;
                    out.push(UndoItem {
                        rel_path: item.rel_path.clone(),
                        action: "restore".into(),
                        ok: false,
                        message: Some("hash mismatch after restore".into()),
                    });
                }
            }
            other => {
                failed += 1;
                out.push(UndoItem {
                    rel_path: item.rel_path.clone(),
                    action: "unknown".into(),
                    ok: false,
                    message: Some(format!("unknown snapshot action: {other}")),
                });
            }
        }
    }

    Ok(UndoReport {
        restored,
        removed,
        failed,
        items: out,
    })
}
