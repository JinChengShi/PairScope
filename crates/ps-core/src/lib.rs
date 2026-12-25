//! PairScope 核心纯函数库：编码、换行、行切分、行级 diff 与 hunk、相同行折叠。
//! 不进行任何文件系统 IO，便于单元测试与跨平台复用。

pub mod diff;
pub mod encoding;
pub mod fold;
pub mod newline;

pub use diff::{
    diff_lines, diff_lines_with, normalize_whitespace, DiffOptions, DiffResult, DiffRow, DiffStats,
    Hunk, RowKind,
};
pub use encoding::{
    decode_with, detect_and_decode, encode_text, is_binary, DecodedText, EncodingId,
    BINARY_SNIFF_LEN,
};
pub use fold::{build_view, find_fold_spans, remap_hunks, FoldSpan, ViewItem, FOLD_SAME_THRESHOLD};
pub use newline::{detect_newline, normalize_newlines, split_lines, LineEnding};
