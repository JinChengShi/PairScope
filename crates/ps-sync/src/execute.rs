//! 同步执行：快照先行（fail-closed）→ 原子写 → 校验；逐项记录成功 / 跳过 / 失败 / 取消。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use ps_fs::{
    atomic_write, backup_target_file, create_snapshot, hash_bytes, hash_file, set_mtime,
    write_manifest, SnapshotItem,
};
use serde::{Deserialize, Serialize};

use crate::{ActionKind, PlanItem, SyncError, SyncPlan};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemStatus {
    Success,
    Skipped,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ItemResult {
    pub rel_path: String,
    pub action: String,
    pub status: ItemStatus,
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncReport {
    pub snapshot_id: String,
    pub snapshot_dir: String,
    pub results: Vec<ItemResult>,
    pub succeeded: usize,
    pub skipped: usize,
    pub failed: usize,
    pub cancelled: usize,
    pub bytes_written: u64,
}

pub struct SyncOptions {
    pub snapshots_root: PathBuf,
    pub snapshot_id: String,
    pub verify: bool,
}

impl SyncOptions {
    pub fn new(snapshots_root: impl Into<PathBuf>, snapshot_id: impl Into<String>) -> Self {
        Self {
            snapshots_root: snapshots_root.into(),
            snapshot_id: snapshot_id.into(),
            verify: true,
        }
    }
}

struct ReadyItem {
    rel_path: String,
    kind: ActionKind,
    source_rel: Option<String>,
    /// 快照时目标文件的哈希（overwrite / delete 用于检测并发修改）。
    original_hash: Option<String>,
}

fn result(
    rel_path: &str,
    action: ActionKind,
    status: ItemStatus,
    message: Option<String>,
) -> ItemResult {
    ItemResult {
        rel_path: rel_path.to_owned(),
        action: action.as_str().to_owned(),
        status,
        message,
    }
}

pub fn execute_plan(
    plan: &SyncPlan,
    source_root: &Path,
    target_root: &Path,
    options: &SyncOptions,
) -> Result<SyncReport, SyncError> {
    execute_plan_cancellable(plan, source_root, target_root, options, None)
}

pub fn execute_plan_cancellable(
    plan: &SyncPlan,
    source_root: &Path,
    target_root: &Path,
    options: &SyncOptions,
    cancel: Option<&AtomicBool>,
) -> Result<SyncReport, SyncError> {
    if !target_root.is_dir() {
        return Err(SyncError::InvalidPlan(format!(
            "target root is not a directory: {}",
            target_root.display()
        )));
    }

    let actions: Vec<&PlanItem> = plan
        .items
        .iter()
        .filter(|item| item.kind != ActionKind::Skip)
        .collect();

    // 1) 快照目录 + 初始 manifest（失败则整次中止，不写任何目标文件）
    let (snap_dir, mut manifest) = create_snapshot(
        &options.snapshots_root,
        &options.snapshot_id,
        plan.direction.label(),
        target_root,
        Vec::new(),
    )
    .map_err(|e| SyncError::SnapshotFailed(e.to_string()))?;

    let mut results: Vec<ItemResult> = Vec::new();
    let mut manifest_items: Vec<SnapshotItem> = Vec::new();
    let mut ready: Vec<ReadyItem> = Vec::new();

    // 2) 备份阶段：覆盖 / 删除的目标文件先进入快照并校验哈希
    for item in &actions {
        let rel = &item.rel_path;
        let target_path = target_root.join(rel);
        match item.kind {
            ActionKind::Copy => {
                if target_path.exists() {
                    results.push(result(
                        rel,
                        ActionKind::Copy,
                        ItemStatus::Skipped,
                        Some("target changed: appeared after scan".into()),
                    ));
                    continue;
                }
                manifest_items.push(SnapshotItem {
                    action: "copy".into(),
                    rel_path: rel.clone(),
                    backup_rel: None,
                    original_hash: None,
                    original_size: None,
                    original_mtime_secs: None,
                });
                ready.push(ReadyItem {
                    rel_path: rel.clone(),
                    kind: ActionKind::Copy,
                    source_rel: item.source_rel.clone().or_else(|| Some(rel.clone())),
                    original_hash: None,
                });
            }
            ActionKind::Overwrite | ActionKind::Delete => {
                if !target_path.exists() {
                    results.push(result(
                        rel,
                        item.kind,
                        ItemStatus::Skipped,
                        Some("target changed: missing at snapshot time".into()),
                    ));
                    continue;
                }
                let mut backup = backup_target_file(&snap_dir, rel, &target_path)
                    .map_err(|e| SyncError::SnapshotFailed(format!("{rel}: {e}")))?;

                if let Some(expected) = &item.expected_target_hash {
                    if backup.original_hash.as_deref() != Some(expected.as_str()) {
                        if let Some(backup_rel) = &backup.backup_rel {
                            let _ = fs::remove_file(snap_dir.join(backup_rel));
                        }
                        results.push(result(
                            rel,
                            item.kind,
                            ItemStatus::Skipped,
                            Some("target changed since scan".into()),
                        ));
                        continue;
                    }
                }

                backup.action = item.kind.as_str().to_owned();
                let original_hash = backup.original_hash.clone();
                ready.push(ReadyItem {
                    rel_path: rel.clone(),
                    kind: item.kind,
                    source_rel: item.source_rel.clone(),
                    original_hash,
                });
                manifest_items.push(backup);
            }
            ActionKind::Skip => {}
        }
    }

    // 3) 写入完整 manifest；失败同样中止（此时尚未写任何目标文件）
    manifest.items = manifest_items;
    write_manifest(&snap_dir, &manifest).map_err(|e| SyncError::SnapshotFailed(e.to_string()))?;

    // 4) 执行阶段
    let mut bytes_written: u64 = 0;
    for (processed, ready_item) in ready.iter().enumerate() {
        let cancelled = cancel
            .map(|flag| flag.load(Ordering::SeqCst))
            .unwrap_or(false);
        if cancelled {
            for rest in &ready[processed..] {
                results.push(result(
                    &rest.rel_path,
                    rest.kind,
                    ItemStatus::Cancelled,
                    None,
                ));
            }
            break;
        }

        let rel = &ready_item.rel_path;
        let target_path = target_root.join(rel);

        match ready_item.kind {
            ActionKind::Delete => {
                match hash_file(&target_path) {
                    Ok(current) if Some(&current) == ready_item.original_hash.as_ref() => {}
                    Ok(_) => {
                        results.push(result(
                            rel,
                            ActionKind::Delete,
                            ItemStatus::Skipped,
                            Some("target changed during sync".into()),
                        ));
                        continue;
                    }
                    Err(e) => {
                        results.push(result(
                            rel,
                            ActionKind::Delete,
                            ItemStatus::Failed,
                            Some(format!("read target failed: {e}")),
                        ));
                        continue;
                    }
                }
                match fs::remove_file(&target_path) {
                    Ok(_) => {
                        results.push(result(rel, ActionKind::Delete, ItemStatus::Success, None))
                    }
                    Err(e) => results.push(result(
                        rel,
                        ActionKind::Delete,
                        ItemStatus::Failed,
                        Some(format!("delete failed: {e}")),
                    )),
                }
            }
            ActionKind::Copy | ActionKind::Overwrite => {
                let source_rel = ready_item.source_rel.clone().unwrap_or_else(|| rel.clone());
                let source_path = source_root.join(&source_rel);
                let data = match fs::read(&source_path) {
                    Ok(d) => d,
                    Err(e) => {
                        results.push(result(
                            rel,
                            ready_item.kind,
                            ItemStatus::Failed,
                            Some(format!("read source failed: {e}")),
                        ));
                        continue;
                    }
                };

                if ready_item.kind == ActionKind::Overwrite {
                    let unchanged = match hash_file(&target_path) {
                        Ok(current) => Some(&current) == ready_item.original_hash.as_ref(),
                        Err(_) => false,
                    };
                    if !unchanged {
                        results.push(result(
                            rel,
                            ready_item.kind,
                            ItemStatus::Skipped,
                            Some("target changed during sync".into()),
                        ));
                        continue;
                    }
                } else if target_path.exists() {
                    results.push(result(
                        rel,
                        ready_item.kind,
                        ItemStatus::Skipped,
                        Some("target changed during sync".into()),
                    ));
                    continue;
                }

                if let Err(e) = atomic_write(&target_path, &data) {
                    results.push(result(
                        rel,
                        ready_item.kind,
                        ItemStatus::Failed,
                        Some(format!("write failed: {e}")),
                    ));
                    continue;
                }
                let source_mtime = fs::metadata(&source_path)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64);
                let _ = set_mtime(&target_path, source_mtime);

                if options.verify {
                    let expected = hash_bytes(&data);
                    let actual = hash_file(&target_path)?;
                    if actual != expected {
                        results.push(result(
                            rel,
                            ready_item.kind,
                            ItemStatus::Failed,
                            Some("verification mismatch after write".into()),
                        ));
                        continue;
                    }
                }
                bytes_written += data.len() as u64;
                results.push(result(rel, ready_item.kind, ItemStatus::Success, None));
            }
            ActionKind::Skip => {}
        }
    }

    let mut succeeded = 0;
    let mut skipped = 0;
    let mut failed = 0;
    let mut cancelled = 0;
    for item in &results {
        match item.status {
            ItemStatus::Success => succeeded += 1,
            ItemStatus::Skipped => skipped += 1,
            ItemStatus::Failed => failed += 1,
            ItemStatus::Cancelled => cancelled += 1,
        }
    }

    Ok(SyncReport {
        snapshot_id: options.snapshot_id.clone(),
        snapshot_dir: snap_dir.display().to_string(),
        results,
        succeeded,
        skipped,
        failed,
        cancelled,
        bytes_written,
    })
}
