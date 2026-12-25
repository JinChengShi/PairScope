//! PairScope 核心 CLI。
//! 用法：
//!   ps-cli spike                 运行 M0 技术验证（S1 大文本 diff / S4 编码样本 / S5 同步故障注入）
//!   ps-cli diff <left> <right>   对比两个文本文件并输出摘要
//!   ps-cli scan <left_dir> <right_dir>  对比两个目录并输出差异清单

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::ExitCode;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use ps_core::{
    detect_and_decode, detect_newline, diff_lines, normalize_newlines, split_lines, EncodingId,
    LineEnding,
};
use ps_fs::{scan_pair, EntryStatus, ScanCache, DEFAULT_IGNORED};
use ps_sync::{
    build_plan, execute_plan, execute_plan_cancellable, undo_snapshot, ActionKind, Direction,
    SyncError, SyncOptions,
};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None | Some("help") | Some("--help") | Some("-h") => {
            print_help();
            ExitCode::SUCCESS
        }
        Some("spike") => {
            if run_spike() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Some("diff") => {
            if args.len() < 3 {
                eprintln!("usage: ps-cli diff <left> <right>");
                return ExitCode::from(2);
            }
            match run_diff(Path::new(&args[1]), Path::new(&args[2])) {
                Ok(()) => ExitCode::SUCCESS,
                Err(e) => {
                    eprintln!("diff failed: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        Some("scan") => {
            if args.len() < 3 {
                eprintln!("usage: ps-cli scan <left_dir> <right_dir>");
                return ExitCode::from(2);
            }
            match run_scan(Path::new(&args[1]), Path::new(&args[2])) {
                Ok(()) => ExitCode::SUCCESS,
                Err(e) => {
                    eprintln!("scan failed: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        Some(other) => {
            eprintln!("unknown command: {other}\n");
            print_help();
            ExitCode::from(2)
        }
    }
}

fn print_help() {
    println!(
        "PairScope CLI {}\n\nCommands:\n  spike                          M0 verification: S1 diff benchmark / S4 encoding / S5 sync fault injection\n  diff <left> <right>            Compare two text files and print summary\n  scan <left_dir> <right_dir>    Compare two directories and list differences\n  help                           Show this help",
        env!("CARGO_PKG_VERSION")
    );
}

fn run_diff(left_path: &Path, right_path: &Path) -> std::io::Result<()> {
    let left_bytes = fs::read(left_path)?;
    let right_bytes = fs::read(right_path)?;
    let left = detect_and_decode(&left_bytes);
    let right = detect_and_decode(&right_bytes);

    let left_lines = split_lines(&left.text);
    let right_lines = split_lines(&right.text);
    let start = Instant::now();
    let result = diff_lines(&left_lines, &right_lines);
    let elapsed = start.elapsed();

    println!(
        "left : {} [{} · {}]",
        left_path.display(),
        left.encoding.label(),
        detect_newline(&left.text).label()
    );
    println!(
        "right: {} [{} · {}]",
        right_path.display(),
        right.encoding.label(),
        detect_newline(&right.text).label()
    );
    println!(
        "stats: same={} added={} deleted={} modified={} hunks={} time={:.1}ms",
        result.stats.same,
        result.stats.added,
        result.stats.deleted,
        result.stats.modified,
        result.hunks.len(),
        elapsed.as_secs_f64() * 1000.0
    );
    let mut printed = 0usize;
    for row in &result.rows {
        if row.kind == ps_core::RowKind::Same {
            continue;
        }
        let mark = match row.kind {
            ps_core::RowKind::Added => '+',
            ps_core::RowKind::Deleted => '-',
            ps_core::RowKind::Modified => '~',
            ps_core::RowKind::Same => ' ',
        };
        let text = row.right.as_deref().or(row.left.as_deref()).unwrap_or("");
        println!(
            "{} L{} R{} | {}",
            mark,
            row.left_line
                .map(|n| n.to_string())
                .unwrap_or_else(|| "-".into()),
            row.right_line
                .map(|n| n.to_string())
                .unwrap_or_else(|| "-".into()),
            text
        );
        printed += 1;
        if printed >= 40 {
            println!(
                "... ({} more diff rows)",
                result.rows.len().saturating_sub(printed)
            );
            break;
        }
    }
    Ok(())
}

fn run_scan(left: &Path, right: &Path) -> std::io::Result<()> {
    let mut cache = ScanCache::new();
    let entries = scan_pair(left, right, DEFAULT_IGNORED, &mut cache)?;
    let mut same = 0;
    let mut modified = 0;
    let mut left_only = 0;
    let mut right_only = 0;
    for entry in &entries {
        match entry.status {
            EntryStatus::Same => same += 1,
            EntryStatus::Modified => {
                modified += 1;
                println!("~ {}", entry.rel_path);
            }
            EntryStatus::LeftOnly => {
                left_only += 1;
                println!("- {}", entry.rel_path);
            }
            EntryStatus::RightOnly => {
                right_only += 1;
                println!("+ {}", entry.rel_path);
            }
        }
    }
    println!(
        "summary: files={} same={} modified={} left_only={} right_only={}",
        entries.len(),
        same,
        modified,
        left_only,
        right_only
    );
    Ok(())
}

// ---------------------------------------------------------------------------
// M0 spike: S1 大文本 diff 基准
// ---------------------------------------------------------------------------

fn bench_diff(label: &str, line_count: usize, change_every: usize, threshold_ms: f64) -> bool {
    let left: Vec<String> = (0..line_count)
        .map(|i| {
            format!(
                "line {i:08} function compare(left: Row, right: Row) -> DiffRow {{ value = {}; }}",
                (i * 7) % 1000
            )
        })
        .collect();
    let mut right = left.clone();
    for i in (0..line_count).step_by(change_every) {
        right[i] = format!("{} // changed {}", right[i], i);
    }
    let bytes: usize = left.iter().map(|l| l.len() + 1).sum();

    let start = Instant::now();
    let result = diff_lines(&left, &right);
    let ms = start.elapsed().as_secs_f64() * 1000.0;
    let pass = ms <= threshold_ms;
    println!(
        "[S1 {label}] size={:.2}MB lines={} diff_rows={} hunks={} modified={} time={ms:.1}ms threshold={threshold_ms}ms -> {}",
        bytes as f64 / (1024.0 * 1024.0),
        line_count,
        result.rows.len(),
        result.hunks.len(),
        result.stats.modified,
        if pass { "PASS" } else { "FAIL" }
    );
    pass
}

// ---------------------------------------------------------------------------
// M0 spike: S4 编码 / 换行样本集
// ---------------------------------------------------------------------------

fn s4_check(pass: &mut usize, total: &mut usize, label: &str, ok: bool, detail: &str) {
    *total += 1;
    if ok {
        *pass += 1;
    }
    println!(
        "  [S4] {label:<26} {}  {detail}",
        if ok { "PASS" } else { "FAIL" }
    );
}

fn run_encoding_checks() -> (usize, usize) {
    let mut pass = 0usize;
    let mut total = 0usize;

    let d = detect_and_decode("你好，PairScope".as_bytes());
    s4_check(
        &mut pass,
        &mut total,
        "utf8",
        d.encoding == EncodingId::Utf8 && d.text == "你好，PairScope",
        d.encoding.label(),
    );

    let mut bom = vec![0xEF, 0xBB, 0xBF];
    bom.extend_from_slice(b"abc");
    let d = detect_and_decode(&bom);
    s4_check(
        &mut pass,
        &mut total,
        "utf8_bom",
        d.encoding == EncodingId::Utf8Bom && d.text == "abc",
        d.encoding.label(),
    );

    let s = "对镜 123";
    let mut le = vec![0xFF, 0xFE];
    for u in s.encode_utf16() {
        le.extend_from_slice(&u.to_le_bytes());
    }
    let d = detect_and_decode(&le);
    s4_check(
        &mut pass,
        &mut total,
        "utf16_le",
        d.encoding == EncodingId::Utf16Le && d.text == s,
        d.encoding.label(),
    );

    let mut be = vec![0xFE, 0xFF];
    for u in s.encode_utf16() {
        be.extend_from_slice(&u.to_be_bytes());
    }
    let d = detect_and_decode(&be);
    s4_check(
        &mut pass,
        &mut total,
        "utf16_be",
        d.encoding == EncodingId::Utf16Be && d.text == s,
        d.encoding.label(),
    );

    // "中文测试" 的 GBK / GB18030 字节
    let gb = [0xD6u8, 0xD0, 0xCE, 0xC4, 0xB2, 0xE2, 0xCA, 0xD4];
    let d = detect_and_decode(&gb);
    s4_check(
        &mut pass,
        &mut total,
        "gb18030",
        d.encoding == EncodingId::Gb18030 && d.text == "中文测试",
        d.encoding.label(),
    );

    let d = detect_and_decode(&[b'c', b'a', b'f', 0xE9]);
    s4_check(
        &mut pass,
        &mut total,
        "latin1",
        d.encoding == EncodingId::Latin1 && d.text == "café",
        d.encoding.label(),
    );

    let d = detect_and_decode(&gb);
    let manual = ps_core::decode_with(&gb, EncodingId::Gb18030);
    s4_check(
        &mut pass,
        &mut total,
        "manual_switch",
        d.had_errors == manual.had_errors && manual.text == "中文测试",
        "decode_with(Gb18030)",
    );

    s4_check(
        &mut pass,
        &mut total,
        "crlf",
        detect_newline("a\r\nb\r\n") == LineEnding::CrLf,
        "CRLF",
    );
    s4_check(
        &mut pass,
        &mut total,
        "lf",
        detect_newline("a\nb\n") == LineEnding::Lf,
        "LF",
    );
    s4_check(
        &mut pass,
        &mut total,
        "cr",
        detect_newline("a\rb\r") == LineEnding::Cr,
        "CR",
    );
    s4_check(
        &mut pass,
        &mut total,
        "mixed",
        detect_newline("a\r\nb\nc\r") == LineEnding::Mixed,
        "Mixed",
    );
    s4_check(
        &mut pass,
        &mut total,
        "normalize",
        normalize_newlines("a\r\nb\rc") == "a\nb\nc",
        "CRLF/CR -> LF",
    );
    s4_check(
        &mut pass,
        &mut total,
        "empty_file",
        split_lines("").is_empty(),
        "0 lines",
    );
    s4_check(
        &mut pass,
        &mut total,
        "trailing_newline",
        split_lines("a\nb\n") == vec!["a", "b"],
        "no extra empty line",
    );

    let long_a = vec!["x".repeat(100_000)];
    let long_b = vec![format!("{}y", "x".repeat(100_000))];
    let r = diff_lines(&long_a, &long_b);
    s4_check(
        &mut pass,
        &mut total,
        "long_line_100k",
        r.stats.modified == 1,
        "1 modified row",
    );

    (pass, total)
}

// ---------------------------------------------------------------------------
// M0 spike: S5 同步 / 快照 / 撤销 故障注入
// ---------------------------------------------------------------------------

fn s5_check(pass: &mut usize, total: &mut usize, label: &str, ok: bool, detail: &str) {
    *total += 1;
    if ok {
        *pass += 1;
    }
    println!(
        "  [S5] {label:<40} {}  {detail}",
        if ok { "PASS" } else { "FAIL" }
    );
}

fn w(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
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

fn scan(left: &Path, right: &Path) -> std::io::Result<Vec<ps_fs::DirEntryDiff>> {
    let mut cache = ScanCache::new();
    scan_pair(left, right, DEFAULT_IGNORED, &mut cache)
}

fn run_sync_fault_checks() -> (usize, usize) {
    let mut pass = 0usize;
    let mut total = 0usize;

    // 1) 正常路径：copy + overwrite + delete，撤销后目标回到初始状态
    {
        let dir = tempfile::tempdir().unwrap();
        let (left, right) = (dir.path().join("left"), dir.path().join("right"));
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        w(&left, "same.txt", "same");
        w(&right, "same.txt", "same");
        w(&left, "mod.txt", "new content");
        w(&right, "mod.txt", "old content");
        w(&left, "added.txt", "added content");
        w(&right, "removed.txt", "removed content");
        let before_right = tree(&right);
        let entries = scan(&left, &right).unwrap();
        let plan = build_plan(&entries, Direction::LeftToRight, true, false, None);
        let report = execute_plan(
            &plan,
            &left,
            &right,
            &SyncOptions::new(dir.path().join("snaps"), "s5-happy"),
        )
        .unwrap();
        let applied = report.succeeded == 3
            && fs::read_to_string(right.join("mod.txt")).unwrap() == "new content"
            && fs::read_to_string(right.join("added.txt")).unwrap() == "added content"
            && !right.join("removed.txt").exists();
        let undo = undo_snapshot(Path::new(&report.snapshot_dir), &right).unwrap();
        let restored = undo.failed == 0 && tree(&right) == before_right;
        s5_check(
            &mut pass,
            &mut total,
            "happy: copy+overwrite+delete+undo",
            applied && restored,
            &format!(
                "succeeded={} restored={} removed={}",
                report.succeeded, undo.restored, undo.removed
            ),
        );
    }

    // 2) 计划后目标被外部修改 → 跳过，不覆盖用户改动
    {
        let dir = tempfile::tempdir().unwrap();
        let (left, right) = (dir.path().join("left"), dir.path().join("right"));
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        w(&left, "mod.txt", "new");
        w(&right, "mod.txt", "old");
        w(&left, "copy.txt", "copy me");
        let entries = scan(&left, &right).unwrap();
        let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);
        w(&right, "mod.txt", "user edit");
        let report = execute_plan(
            &plan,
            &left,
            &right,
            &SyncOptions::new(dir.path().join("snaps"), "s5-changed"),
        )
        .unwrap();
        let ok = report.succeeded == 1
            && report.skipped == 1
            && fs::read_to_string(right.join("mod.txt")).unwrap() == "user edit"
            && right.join("copy.txt").exists();
        s5_check(
            &mut pass,
            &mut total,
            "target changed after plan -> skipped",
            ok,
            &format!(
                "succeeded={} skipped={} failed={}",
                report.succeeded, report.skipped, report.failed
            ),
        );
    }

    // 3) 快照失败 → fail-closed，目标完全不变
    {
        let dir = tempfile::tempdir().unwrap();
        let (left, right) = (dir.path().join("left"), dir.path().join("right"));
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        w(&left, "a.txt", "new a");
        w(&right, "a.txt", "old a");
        w(&left, "b.txt", "b");
        let before_right = tree(&right);
        let entries = scan(&left, &right).unwrap();
        let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);
        let blocker = dir.path().join("blocker");
        fs::write(&blocker, "not a directory").unwrap();
        let result = execute_plan(&plan, &left, &right, &SyncOptions::new(&blocker, "s5-fail"));
        let ok =
            matches!(result, Err(SyncError::SnapshotFailed(_))) && tree(&right) == before_right;
        s5_check(
            &mut pass,
            &mut total,
            "snapshot failure -> fail-closed",
            ok,
            "target untouched",
        );
    }

    // 4) 执行前源文件丢失 → 该项失败，其余继续；撤销可清理已复制项
    {
        let dir = tempfile::tempdir().unwrap();
        let (left, right) = (dir.path().join("left"), dir.path().join("right"));
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        w(&left, "a.txt", "A");
        w(&left, "b.txt", "B");
        let entries = scan(&left, &right).unwrap();
        let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);
        fs::remove_file(left.join("a.txt")).unwrap();
        let report = execute_plan(
            &plan,
            &left,
            &right,
            &SyncOptions::new(dir.path().join("snaps"), "s5-missing"),
        )
        .unwrap();
        let before_undo = report.succeeded == 1
            && report.failed == 1
            && !right.join("a.txt").exists()
            && right.join("b.txt").exists();
        let undo = undo_snapshot(Path::new(&report.snapshot_dir), &right).unwrap();
        let ok = before_undo && undo.failed == 0 && tree(&right).is_empty();
        s5_check(
            &mut pass,
            &mut total,
            "missing source -> item failed, undo cleans",
            ok,
            &format!("succeeded={} failed={}", report.succeeded, report.failed),
        );
    }

    // 5) 取消 → 全部标记 Cancelled，目标不变
    {
        let dir = tempfile::tempdir().unwrap();
        let (left, right) = (dir.path().join("left"), dir.path().join("right"));
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        w(&left, "a.txt", "A");
        w(&left, "b.txt", "B");
        let before_right = tree(&right);
        let entries = scan(&left, &right).unwrap();
        let plan = build_plan(&entries, Direction::LeftToRight, false, false, None);
        let cancel = AtomicBool::new(true);
        let report = execute_plan_cancellable(
            &plan,
            &left,
            &right,
            &SyncOptions::new(dir.path().join("snaps"), "s5-cancel"),
            Some(&cancel),
        )
        .unwrap();
        let ok = report.cancelled == 2 && report.succeeded == 0 && tree(&right) == before_right;
        s5_check(
            &mut pass,
            &mut total,
            "cancel before execute -> nothing written",
            ok,
            &format!("cancelled={}", report.cancelled),
        );
    }

    // 6) 计划分类：默认不勾选删除，镜像模式启用删除
    {
        let entries = vec![
            ps_fs::DirEntryDiff {
                rel_path: "only_right.txt".into(),
                status: EntryStatus::RightOnly,
                left_size: None,
                right_size: Some(1),
                left_hash: None,
                right_hash: Some("h".into()),
                left_mtime_secs: None,
                right_mtime_secs: None,
            },
            ps_fs::DirEntryDiff {
                rel_path: "only_left.txt".into(),
                status: EntryStatus::LeftOnly,
                left_size: Some(1),
                right_size: None,
                left_hash: Some("h".into()),
                right_hash: None,
                left_mtime_secs: None,
                right_mtime_secs: None,
            },
        ];
        let normal = build_plan(&entries, Direction::LeftToRight, false, false, None);
        let mirror = build_plan(&entries, Direction::LeftToRight, true, false, None);
        let ok = normal.count_of(ActionKind::Delete) == 0
            && normal.count_of(ActionKind::Skip) == 1
            && normal.count_of(ActionKind::Copy) == 1
            && mirror.count_of(ActionKind::Delete) == 1;
        s5_check(
            &mut pass,
            &mut total,
            "plan: deletes off by default, mirror on",
            ok,
            "delete_mode gating",
        );
    }

    (pass, total)
}

fn run_spike() -> bool {
    println!("== PairScope M0 spike ==");
    if cfg!(debug_assertions) {
        println!("note: running in debug build; use `cargo run --release -p ps-cli -- spike` for meaningful S1 timings");
    }
    let mut all = true;

    println!("\n-- S1: large text diff benchmark --");
    all &= bench_diff("1MB", 12_000, 10, 300.0);
    all &= bench_diff("10MB", 120_000, 10, 2000.0);

    println!("\n-- S4: encoding / newline samples --");
    let (s4_pass, s4_total) = run_encoding_checks();
    all &= s4_pass == s4_total;
    println!("  [S4] passed {s4_pass}/{s4_total}");

    println!("\n-- S5: sync / snapshot / undo fault injection --");
    let (s5_pass, s5_total) = run_sync_fault_checks();
    all &= s5_pass == s5_total;
    println!("  [S5] passed {s5_pass}/{s5_total}");

    println!("\nSPIKE RESULT: {}", if all { "PASS" } else { "FAIL" });
    all
}
