//! 原子写入：同目录临时文件 → write → fsync → 原子替换。

use std::fs::{self, File, FileTimes};
use std::io::{self, Write};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tempfile::NamedTempFile;

/// 将 `data` 原子写入 `target`；目标父目录不存在时自动创建。
pub fn atomic_write(target: &Path, data: &[u8]) -> io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "target path has no parent directory",
        )
    })?;
    fs::create_dir_all(parent)?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist(target).map_err(|e| e.error)?;
    Ok(())
}

/// 将 `source` 文件内容原子复制到 `target`（流式写入临时文件 → fsync → 原子替换），并保留源文件修改时间。
pub fn atomic_copy(source: &Path, target: &Path) -> io::Result<()> {
    let src_meta = fs::metadata(source)?;
    if !src_meta.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "source is not a file",
        ));
    }
    let parent = target.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "target path has no parent directory",
        )
    })?;
    fs::create_dir_all(parent)?;
    let mut src = File::open(source)?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    io::copy(&mut src, &mut tmp)?;
    tmp.as_file().sync_all()?;
    if let Ok(mtime) = src_meta.modified() {
        let _ = tmp
            .as_file()
            .set_times(FileTimes::new().set_modified(mtime));
    }
    tmp.persist(target).map_err(|e| e.error)?;
    Ok(())
}

/// 设置文件修改时间（秒级 Unix 时间戳）。
pub fn set_mtime(path: &Path, mtime_secs: Option<i64>) -> io::Result<()> {
    if let Some(secs) = mtime_secs {
        let time = if secs >= 0 {
            UNIX_EPOCH + Duration::from_secs(secs as u64)
        } else {
            UNIX_EPOCH - Duration::from_secs(secs.unsigned_abs())
        };
        fs::set_times(path, FileTimes::new().set_modified(time))?;
    }
    Ok(())
}

pub fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_copy_replaces_target_and_keeps_source_content() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src.bin");
        let dst = dir.path().join("nested").join("dst.bin");
        fs::write(&src, b"source-bytes").unwrap();
        atomic_copy(&src, &dst).unwrap();
        assert_eq!(fs::read(&dst).unwrap(), b"source-bytes");
        fs::write(&src, b"updated").unwrap();
        atomic_copy(&src, &dst).unwrap();
        assert_eq!(fs::read(&dst).unwrap(), b"updated");
    }

    #[test]
    fn atomic_write_creates_and_replaces_without_temp_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("nested").join("file.txt");
        atomic_write(&target, b"first").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");
        atomic_write(&target, b"second").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second");

        let leftovers: Vec<_> = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .filter(|name| name != "file.txt")
            .collect();
        assert!(leftovers.is_empty(), "leftover temp files: {leftovers:?}");
    }
}
