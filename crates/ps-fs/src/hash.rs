//! BLAKE3 文件 / 字节哈希，十六进制小写输出。

use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

pub fn hash_bytes(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

pub fn hash_file(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_are_stable_and_differ() {
        let a = hash_bytes(b"hello");
        assert_eq!(a.len(), 64);
        assert_ne!(a, hash_bytes(b"hello!"));
        assert_eq!(a, hash_bytes(b"hello"));
    }
}
