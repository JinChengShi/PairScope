//! 内置忽略清单：目录 / 文件名精确匹配，以及 `*.ext` 通配后缀。

pub const DEFAULT_IGNORED: &[&str] = &[
    ".git",
    "node_modules",
    ".DS_Store",
    "Thumbs.db",
    "__pycache__",
];

pub fn is_ignored(name: &str, patterns: &[&str]) -> bool {
    patterns.iter().any(|pattern| {
        if let Some(suffix) = pattern.strip_prefix("*.") {
            if suffix.is_empty() {
                return false;
            }
            name.ends_with(pattern) || name.ends_with(&format!(".{suffix}"))
        } else {
            name == *pattern
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_names_and_wildcards() {
        assert!(is_ignored("node_modules", DEFAULT_IGNORED));
        assert!(is_ignored(".DS_Store", DEFAULT_IGNORED));
        assert!(!is_ignored("src", DEFAULT_IGNORED));
        assert!(is_ignored("debug.log", &["*.log"]));
        assert!(!is_ignored("catalog", &["*.log"]));
    }
}
