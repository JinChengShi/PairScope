//! 同步全链路与故障注入测试：计划 → 快照 → 执行 → 校验 → 撤销。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use ps_fs::{scan_pair, ScanCache, DEFAULT_IGNORED};
use ps_sync::{
    build_plan, execute_plan, execute_plan_cancellable, undo_snapshot, ActionKind, Direction,
    ItemStatus, SyncError, SyncOptions,
};

fn write(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

/// 把文件修改时间设为 N 秒前，避免同长度内容在快速写入时与另一侧时间戳完全相同。
fn age_file(path: &Path, secs_ago: u64) {
    let time = std::time::SystemTime::now() - std::time::Duration::from_secs(secs_ago);
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(time)
        .unwrap();
}

fn tree(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if path.is_dir() {
                walk(root, &path, out);
            } else {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("/");
                out.insert(rel, ps_fs::hash_file(&path).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let left = dir.path().join("left");
    let right = dir.path().join("right");
    fs::create_dir_all(&left).unwrap();
    fs::create_dir_all(&right).unwrap();
    (dir, left, right)
}

fn scan(left: &Path, right: &Path) -> Vec<ps_fs::DirEntryDiff> {
    let mut cache = ScanCache::new();
    scan_pair(left, right, DEFAULT_IGNORED, &mut cache).unwrap()
}

#[test]
fn execute_copy_overwrite_and_undo_restores_original() {
    let (dir, left, right) = setup();
    write(&left, "same.txt", "same");
    write(&right, "same.txt", "same");
    write(&left, "mod.txt", "new content");
    write(&right, "mod.txt", "old content");
    age_file(&left.join("mod.txt"), 100);
    write(&left, "only_left.txt", "fresh file");
    write(&right, "only_right.txt", "keep me");

    let before_left = tree(&left);
    let before_right = tree(&right);

    let entries = scan(&left, &right);
    let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);
    assert_eq!(plan.count_of(ActionKind::Copy), 1);
    assert_eq!(plan.count_of(ActionKind::Overwrite), 1);
    assert_eq!(plan.count_of(ActionKind::Delete), 0);
    assert_eq!(plan.count_of(ActionKind::Skip), 1);

    let snap_root = dir.path().join("snapshots");
    let report = execute_plan(
        &plan,
        &left,
        &right,
        &SyncOptions::new(&snap_root, "sync-1"),
    )
    .unwrap();
    assert_eq!(report.succeeded, 2);
    assert_eq!(report.failed, 0);
    assert_eq!(report.skipped, 0);
    assert!(report.bytes_written > 0);
    assert!(PathBuf::from(&report.snapshot_dir)
        .join("manifest.json")
        .exists());

    assert_eq!(
        fs::read_to_string(right.join("mod.txt")).unwrap(),
        "new content"
    );
    assert_eq!(
        fs::read_to_string(right.join("only_left.txt")).unwrap(),
        "fresh file"
    );
    assert_eq!(
        fs::read_to_string(right.join("only_right.txt")).unwrap(),
        "keep me"
    );

    let undo = undo_snapshot(Path::new(&report.snapshot_dir), &right).unwrap();
    assert_eq!(undo.failed, 0);
    assert_eq!(undo.restored, 1);
    assert_eq!(undo.removed, 1);
    assert_eq!(tree(&right), before_right);
    assert_eq!(
        tree(&left),
        before_left,
        "source side must never be modified"
    );
}

#[test]
fn mirror_delete_and_undo_restores_file() {
    let (dir, left, right) = setup();
    write(&left, "a.txt", "A");
    write(&right, "a.txt", "A");
    write(&right, "extra.txt", "extra");

    let before_right = tree(&right);
    let entries = scan(&left, &right);
    let plan = build_plan(&entries, Direction::LeftToRight, true, false, None);
    assert_eq!(plan.count_of(ActionKind::Delete), 1);
    assert_eq!(plan.action_count(), 1);

    let snap_root = dir.path().join("snapshots");
    let report = execute_plan(
        &plan,
        &left,
        &right,
        &SyncOptions::new(&snap_root, "mirror-1"),
    )
    .unwrap();
    assert_eq!(report.succeeded, 1);
    assert_eq!(report.failed, 0);
    assert!(!right.join("extra.txt").exists());

    let undo = undo_snapshot(Path::new(&report.snapshot_dir), &right).unwrap();
    assert_eq!(undo.failed, 0);
    assert_eq!(undo.restored, 1);
    assert_eq!(tree(&right), before_right);
}

#[test]
fn target_changed_after_plan_is_skipped_not_overwritten() {
    let (dir, left, right) = setup();
    write(&left, "mod.txt", "new");
    write(&right, "mod.txt", "old");
    age_file(&left.join("mod.txt"), 100);
    write(&left, "copy.txt", "copy me");

    let entries = scan(&left, &right);
    let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);

    // 模拟：计划生成后、执行前，目标文件被外部修改
    write(&right, "mod.txt", "user edit");

    let snap_root = dir.path().join("snapshots");
    let report = execute_plan(
        &plan,
        &left,
        &right,
        &SyncOptions::new(&snap_root, "changed-1"),
    )
    .unwrap();
    assert_eq!(report.succeeded, 1);
    assert_eq!(report.skipped, 1);
    assert_eq!(report.failed, 0);

    let skipped = report
        .results
        .iter()
        .find(|r| r.rel_path == "mod.txt")
        .unwrap();
    assert_eq!(skipped.status, ItemStatus::Skipped);
    assert_eq!(
        fs::read_to_string(right.join("mod.txt")).unwrap(),
        "user edit"
    );
    assert_eq!(
        fs::read_to_string(right.join("copy.txt")).unwrap(),
        "copy me"
    );

    let undo = undo_snapshot(Path::new(&report.snapshot_dir), &right).unwrap();
    assert_eq!(undo.failed, 0);
    assert!(!right.join("copy.txt").exists());
    assert_eq!(
        fs::read_to_string(right.join("mod.txt")).unwrap(),
        "user edit"
    );
}

#[test]
fn snapshot_failure_aborts_without_writing_anything() {
    let (dir, left, right) = setup();
    write(&left, "a.txt", "new a");
    write(&right, "a.txt", "old a");
    age_file(&left.join("a.txt"), 100);
    write(&left, "b.txt", "b");
    write(&right, "keep.txt", "keep");

    let before_right = tree(&right);
    let entries = scan(&left, &right);
    let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);

    // 快照根目录指向一个已存在的文件 → 无法创建快照目录
    let blocker = dir.path().join("blocker");
    fs::write(&blocker, "not a directory").unwrap();

    let err =
        execute_plan(&plan, &left, &right, &SyncOptions::new(&blocker, "fail-1")).unwrap_err();
    assert!(
        matches!(err, SyncError::SnapshotFailed(_)),
        "unexpected error: {err:?}"
    );
    assert_eq!(
        tree(&right),
        before_right,
        "fail-closed: target must be untouched"
    );
}

#[test]
fn missing_source_fails_that_item_and_others_continue() {
    let (dir, left, right) = setup();
    write(&left, "a.txt", "A");
    write(&left, "b.txt", "B");

    let entries = scan(&left, &right);
    let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);
    assert_eq!(plan.action_count(), 2);

    // 模拟：执行前源文件消失
    fs::remove_file(left.join("a.txt")).unwrap();

    let snap_root = dir.path().join("snapshots");
    let report = execute_plan(
        &plan,
        &left,
        &right,
        &SyncOptions::new(&snap_root, "missing-1"),
    )
    .unwrap();
    assert_eq!(report.succeeded, 1);
    assert_eq!(report.failed, 1);
    let failed = report
        .results
        .iter()
        .find(|r| r.rel_path == "a.txt")
        .unwrap();
    assert_eq!(failed.status, ItemStatus::Failed);
    assert!(failed
        .message
        .as_deref()
        .unwrap_or("")
        .contains("read source failed"));
    assert!(!right.join("a.txt").exists());
    assert_eq!(fs::read_to_string(right.join("b.txt")).unwrap(), "B");

    let undo = undo_snapshot(Path::new(&report.snapshot_dir), &right).unwrap();
    assert_eq!(undo.failed, 0);
    assert!(!right.join("b.txt").exists());
}

#[test]
fn cancel_before_execute_marks_everything_cancelled() {
    let (dir, left, right) = setup();
    write(&left, "a.txt", "A");
    write(&left, "b.txt", "B");

    let entries = scan(&left, &right);
    let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);
    let before_right = tree(&right);

    let cancel = AtomicBool::new(true);
    let snap_root = dir.path().join("snapshots");
    let report = execute_plan_cancellable(
        &plan,
        &left,
        &right,
        &SyncOptions::new(&snap_root, "cancel-1"),
        Some(&cancel),
    )
    .unwrap();
    assert_eq!(report.cancelled, 2);
    assert_eq!(report.succeeded, 0);
    assert_eq!(tree(&right), before_right);
}
