//! 同步计划（dry-run）：把目录扫描结果转换为 Copy / Overwrite / Delete / Skip 动作列表，不触碰磁盘。

use std::collections::BTreeSet;

use ps_fs::{DirEntryDiff, EntryStatus};
use serde::{Deserialize, Serialize};

use crate::Direction;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    Copy,
    Overwrite,
    Delete,
    Skip,
}

impl ActionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ActionKind::Copy => "copy",
            ActionKind::Overwrite => "overwrite",
            ActionKind::Delete => "delete",
            ActionKind::Skip => "skip",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanItem {
    pub rel_path: String,
    pub kind: ActionKind,
    /// 源文件相对路径（Copy / Overwrite 时存在）。
    pub source_rel: Option<String>,
    /// 目标侧在计划生成时的哈希，用于执行前检测「目标已变化」。
    pub expected_target_hash: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncPlan {
    pub direction: Direction,
    pub mirror: bool,
    pub delete_mode: bool,
    pub items: Vec<PlanItem>,
}

impl SyncPlan {
    pub fn action_count(&self) -> usize {
        self.items
            .iter()
            .filter(|i| i.kind != ActionKind::Skip)
            .count()
    }

    pub fn count_of(&self, kind: ActionKind) -> usize {
        self.items.iter().filter(|i| i.kind == kind).count()
    }
}

/// 生成同步计划。
/// - `selected` 为 `None` 表示选中全部差异文件；
/// - `mirror` 为镜像模式，包含删除目标侧多余文件；
/// - `delete_mode` 为显式允许删除目标侧独有文件（非镜像模式下的手动删除）。
pub fn build_plan(
    entries: &[DirEntryDiff],
    direction: Direction,
    mirror: bool,
    delete_mode: bool,
    selected: Option<&BTreeSet<String>>,
) -> SyncPlan {
    let allow_delete = mirror || delete_mode;
    let mut items = Vec::new();

    for entry in entries {
        if entry.status == EntryStatus::Same {
            continue;
        }
        if let Some(set) = selected {
            if !set.contains(&entry.rel_path) {
                continue;
            }
        }

        let rel = &entry.rel_path;
        match (direction, entry.status) {
            // 左 → 右：源在左
            (Direction::LeftToRight, EntryStatus::LeftOnly) => items.push(PlanItem {
                rel_path: rel.clone(),
                kind: ActionKind::Copy,
                source_rel: Some(rel.clone()),
                expected_target_hash: None,
                reason: None,
            }),
            (Direction::LeftToRight, EntryStatus::Modified) => items.push(PlanItem {
                rel_path: rel.clone(),
                kind: ActionKind::Overwrite,
                source_rel: Some(rel.clone()),
                expected_target_hash: entry.right_hash.clone(),
                reason: None,
            }),
            (Direction::LeftToRight, EntryStatus::RightOnly) => {
                if allow_delete {
                    items.push(PlanItem {
                        rel_path: rel.clone(),
                        kind: ActionKind::Delete,
                        source_rel: None,
                        expected_target_hash: entry.right_hash.clone(),
                        reason: None,
                    });
                } else {
                    items.push(PlanItem {
                        rel_path: rel.clone(),
                        kind: ActionKind::Skip,
                        source_rel: None,
                        expected_target_hash: None,
                        reason: Some("仅目标侧存在；删除未启用（需开启镜像或显式允许删除）".into()),
                    });
                }
            }
            // 右 → 左：源在右
            (Direction::RightToLeft, EntryStatus::RightOnly) => items.push(PlanItem {
                rel_path: rel.clone(),
                kind: ActionKind::Copy,
                source_rel: Some(rel.clone()),
                expected_target_hash: None,
                reason: None,
            }),
            (Direction::RightToLeft, EntryStatus::Modified) => items.push(PlanItem {
                rel_path: rel.clone(),
                kind: ActionKind::Overwrite,
                source_rel: Some(rel.clone()),
                expected_target_hash: entry.left_hash.clone(),
                reason: None,
            }),
            (Direction::RightToLeft, EntryStatus::LeftOnly) => {
                if allow_delete {
                    items.push(PlanItem {
                        rel_path: rel.clone(),
                        kind: ActionKind::Delete,
                        source_rel: None,
                        expected_target_hash: entry.left_hash.clone(),
                        reason: None,
                    });
                } else {
                    items.push(PlanItem {
                        rel_path: rel.clone(),
                        kind: ActionKind::Skip,
                        source_rel: None,
                        expected_target_hash: None,
                        reason: Some("仅目标侧存在；删除未启用（需开启镜像或显式允许删除）".into()),
                    });
                }
            }
            (_, EntryStatus::Same) => {}
        }
    }

    SyncPlan {
        direction,
        mirror,
        delete_mode,
        items,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(
        rel: &str,
        status: EntryStatus,
        left_hash: Option<&str>,
        right_hash: Option<&str>,
    ) -> DirEntryDiff {
        DirEntryDiff {
            rel_path: rel.into(),
            status,
            left_size: left_hash.map(|_| 1),
            right_size: right_hash.map(|_| 1),
            left_hash: left_hash.map(str::to_owned),
            right_hash: right_hash.map(str::to_owned),
            left_mtime_secs: None,
            right_mtime_secs: None,
        }
    }

    fn entries() -> Vec<DirEntryDiff> {
        vec![
            entry("same.txt", EntryStatus::Same, Some("h0"), Some("h0")),
            entry("mod.txt", EntryStatus::Modified, Some("h1"), Some("h2")),
            entry("only-left.txt", EntryStatus::LeftOnly, Some("h3"), None),
            entry("only-right.txt", EntryStatus::RightOnly, None, Some("h4")),
        ]
    }

    #[test]
    fn left_to_right_without_deletes() {
        let plan = build_plan(&entries(), Direction::LeftToRight, false, false, None);
        assert_eq!(plan.count_of(ActionKind::Copy), 1);
        assert_eq!(plan.count_of(ActionKind::Overwrite), 1);
        assert_eq!(plan.count_of(ActionKind::Delete), 0);
        assert_eq!(plan.count_of(ActionKind::Skip), 1);
        assert_eq!(plan.action_count(), 2);

        let overwrite = plan.items.iter().find(|i| i.rel_path == "mod.txt").unwrap();
        assert_eq!(overwrite.kind, ActionKind::Overwrite);
        assert_eq!(overwrite.source_rel.as_deref(), Some("mod.txt"));
        assert_eq!(overwrite.expected_target_hash.as_deref(), Some("h2"));
    }

    #[test]
    fn mirror_enables_deletes() {
        let plan = build_plan(&entries(), Direction::LeftToRight, true, false, None);
        let del = plan
            .items
            .iter()
            .find(|i| i.rel_path == "only-right.txt")
            .unwrap();
        assert_eq!(del.kind, ActionKind::Delete);
        assert_eq!(del.expected_target_hash.as_deref(), Some("h4"));
    }

    #[test]
    fn right_to_left_is_symmetric() {
        let plan = build_plan(&entries(), Direction::RightToLeft, false, true, None);
        let copy = plan
            .items
            .iter()
            .find(|i| i.rel_path == "only-right.txt")
            .unwrap();
        assert_eq!(copy.kind, ActionKind::Copy);
        let del = plan
            .items
            .iter()
            .find(|i| i.rel_path == "only-left.txt")
            .unwrap();
        assert_eq!(del.kind, ActionKind::Delete);
        let overwrite = plan.items.iter().find(|i| i.rel_path == "mod.txt").unwrap();
        assert_eq!(overwrite.expected_target_hash.as_deref(), Some("h1"));
    }

    #[test]
    fn selection_filters_items() {
        let selected: BTreeSet<String> = ["only-left.txt".to_string()].into_iter().collect();
        let plan = build_plan(
            &entries(),
            Direction::LeftToRight,
            true,
            false,
            Some(&selected),
        );
        assert_eq!(plan.items.len(), 1);
        assert_eq!(plan.items[0].rel_path, "only-left.txt");
        assert_eq!(plan.items[0].kind, ActionKind::Copy);
    }
}
