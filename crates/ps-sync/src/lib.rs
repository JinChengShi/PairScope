//! PairScope 同步核心：计划（dry-run）、快照先行执行、校验与撤销。

pub mod execute;
pub mod plan;
pub mod undo;

pub use execute::{
    execute_plan, execute_plan_cancellable, ItemResult, ItemStatus, SyncOptions, SyncReport,
};
pub use plan::{build_plan, ActionKind, PlanItem, SyncPlan};
pub use undo::{undo_snapshot, UndoItem, UndoReport};

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    LeftToRight,
    RightToLeft,
}

impl Direction {
    pub fn label(self) -> &'static str {
        match self {
            Direction::LeftToRight => "left_to_right",
            Direction::RightToLeft => "right_to_left",
        }
    }

    pub fn is_left_to_right(self) -> bool {
        matches!(self, Direction::LeftToRight)
    }
}

#[derive(Debug, Error)]
pub enum SyncError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("snapshot failed: {0}")]
    SnapshotFailed(String),
    #[error("invalid plan: {0}")]
    InvalidPlan(String),
    #[error("invalid snapshot manifest: {0}")]
    InvalidManifest(String),
}
