//! PairScope 文件系统层：目录扫描、忽略规则、BLAKE3 哈希、原子写、快照。

pub mod atomic;
pub mod hash;
pub mod ignore;
pub mod scan;
pub mod snapshot;

pub use atomic::{atomic_copy, atomic_write, set_mtime, unix_now};
pub use hash::{hash_bytes, hash_file};
pub use ignore::{is_ignored, DEFAULT_IGNORED};
pub use scan::{
    scan_pair, scan_tree, scan_tree_controlled, DirEntryDiff, DirNode, DirScanResult, DirStats,
    EntryStatus, NodeKind, ScanCache,
};
pub use snapshot::{
    backup_path_for, backup_target_file, create_snapshot, read_manifest, snapshot_dir,
    write_manifest, SnapshotItem, SnapshotManifest, FILES_DIR, MANIFEST_FILE,
};
