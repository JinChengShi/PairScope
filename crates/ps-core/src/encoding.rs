//! 编码检测与解码。
//! 回退链：BOM（UTF-8 / UTF-16）→ 严格 UTF-8 → GB18030 → Latin-1。

use encoding_rs::GB18030;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EncodingId {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Gb18030,
    Latin1,
}

impl EncodingId {
    pub fn label(self) -> &'static str {
        match self {
            EncodingId::Utf8 => "UTF-8",
            EncodingId::Utf8Bom => "UTF-8 BOM",
            EncodingId::Utf16Le => "UTF-16 LE",
            EncodingId::Utf16Be => "UTF-16 BE",
            EncodingId::Gb18030 => "GB18030",
            EncodingId::Latin1 => "Latin-1",
        }
    }

    /// 由界面展示的编码名称还原为编码枚举。
    pub fn from_label(label: &str) -> Option<Self> {
        match label {
            "UTF-8" => Some(EncodingId::Utf8),
            "UTF-8 BOM" => Some(EncodingId::Utf8Bom),
            "UTF-16 LE" => Some(EncodingId::Utf16Le),
            "UTF-16 BE" => Some(EncodingId::Utf16Be),
            "GB18030" => Some(EncodingId::Gb18030),
            "Latin-1" => Some(EncodingId::Latin1),
            _ => None,
        }
    }
}

/// 按指定编码把文本编码为字节（保存编辑结果时使用，尽量保持原文件编码与 BOM）。
pub fn encode_text(text: &str, encoding: EncodingId) -> Result<Vec<u8>, String> {
    match encoding {
        EncodingId::Utf8 => Ok(text.as_bytes().to_vec()),
        EncodingId::Utf8Bom => {
            let mut out = Vec::with_capacity(text.len() + 3);
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            out.extend_from_slice(text.as_bytes());
            Ok(out)
        }
        EncodingId::Utf16Le | EncodingId::Utf16Be => {
            let le = encoding == EncodingId::Utf16Le;
            let mut out = Vec::with_capacity(text.len() * 2 + 2);
            out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
            for unit in text.encode_utf16() {
                out.extend_from_slice(&if le {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
            Ok(out)
        }
        EncodingId::Gb18030 => {
            let (bytes, _, had_errors) = GB18030.encode(text);
            if had_errors {
                return Err("文本包含 GB18030 无法表示的字符".into());
            }
            Ok(bytes.into_owned())
        }
        EncodingId::Latin1 => {
            let mut out = Vec::with_capacity(text.len());
            for ch in text.chars() {
                if (ch as u32) <= 0xFF {
                    out.push(ch as u8);
                } else {
                    return Err(format!("字符「{ch}」无法用 Latin-1 表示"));
                }
            }
            Ok(out)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedText {
    pub text: String,
    pub encoding: EncodingId,
    pub had_errors: bool,
}

/// 二进制嗅探只看文件头 8192 字节。
pub const BINARY_SNIFF_LEN: usize = 8192;

/// 二进制判定：带 BOM 的文本先排除；样本含 NUL 字节，或不可打印控制字符占比 > 1% 视为二进制。
pub fn is_binary(bytes: &[u8]) -> bool {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF])
        || bytes.starts_with(&[0xFF, 0xFE])
        || bytes.starts_with(&[0xFE, 0xFF])
    {
        return false;
    }
    let sample = &bytes[..bytes.len().min(BINARY_SNIFF_LEN)];
    if sample.is_empty() {
        return false;
    }
    if sample.contains(&0) {
        return true;
    }
    let suspicious = sample
        .iter()
        .filter(|&&b| b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r' | 0x0C | 0x1B))
        .count();
    suspicious * 100 > sample.len()
}

/// 自动检测编码并解码为 UTF-8 字符串。
pub fn detect_and_decode(bytes: &[u8]) -> DecodedText {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return decode_utf8_lossy(&bytes[3..], EncodingId::Utf8Bom);
    }
    if bytes.starts_with(&[0xFF, 0xFE]) && !bytes.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        return decode_utf16(&bytes[2..], true);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return decode_utf16(&bytes[2..], false);
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return DecodedText {
            text: text.to_owned(),
            encoding: EncodingId::Utf8,
            had_errors: false,
        };
    }
    let (text, _, had_errors) = GB18030.decode(bytes);
    if !had_errors {
        return DecodedText {
            text: text.into_owned(),
            encoding: EncodingId::Gb18030,
            had_errors: false,
        };
    }
    DecodedText {
        text: bytes.iter().map(|&b| b as char).collect(),
        encoding: EncodingId::Latin1,
        had_errors: false,
    }
}

/// 按指定编码解码（供 UI 手动切换编码使用）。
pub fn decode_with(bytes: &[u8], encoding: EncodingId) -> DecodedText {
    match encoding {
        EncodingId::Utf8 | EncodingId::Utf8Bom => decode_utf8_lossy(bytes, encoding),
        EncodingId::Utf16Le => decode_utf16(bytes, true),
        EncodingId::Utf16Be => decode_utf16(bytes, false),
        EncodingId::Gb18030 => {
            let (text, _, had_errors) = GB18030.decode(bytes);
            DecodedText {
                text: text.into_owned(),
                encoding,
                had_errors,
            }
        }
        EncodingId::Latin1 => DecodedText {
            text: bytes.iter().map(|&b| b as char).collect(),
            encoding,
            had_errors: false,
        },
    }
}

fn decode_utf8_lossy(bytes: &[u8], encoding: EncodingId) -> DecodedText {
    let valid = std::str::from_utf8(bytes);
    DecodedText {
        text: match valid {
            Ok(s) => s.to_owned(),
            Err(_) => String::from_utf8_lossy(bytes).into_owned(),
        },
        encoding,
        had_errors: valid.is_err(),
    }
}

fn decode_utf16(bytes: &[u8], le: bool) -> DecodedText {
    let had_odd = bytes.len() % 2 == 1;
    let even = bytes.len() - bytes.len() % 2;
    let units: Vec<u16> = bytes[..even]
        .chunks(2)
        .map(|c| {
            if le {
                u16::from_le_bytes([c[0], c[1]])
            } else {
                u16::from_be_bytes([c[0], c[1]])
            }
        })
        .collect();
    let mut text = String::with_capacity(units.len());
    let mut had_errors = had_odd;
    for item in char::decode_utf16(units) {
        match item {
            Ok(ch) => text.push(ch),
            Err(_) => {
                text.push('\u{FFFD}');
                had_errors = true;
            }
        }
    }
    DecodedText {
        text,
        encoding: if le {
            EncodingId::Utf16Le
        } else {
            EncodingId::Utf16Be
        },
        had_errors,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_plain() {
        let d = detect_and_decode("你好，PairScope".as_bytes());
        assert_eq!(d.encoding, EncodingId::Utf8);
        assert_eq!(d.text, "你好，PairScope");
        assert!(!d.had_errors);
    }

    #[test]
    fn utf8_with_bom_is_stripped() {
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice("abc".as_bytes());
        let d = detect_and_decode(&bytes);
        assert_eq!(d.encoding, EncodingId::Utf8Bom);
        assert_eq!(d.text, "abc");
    }

    #[test]
    fn utf16_le_and_be_with_bom() {
        let s = "对镜 123";
        let mut le = vec![0xFF, 0xFE];
        for u in s.encode_utf16() {
            le.extend_from_slice(&u.to_le_bytes());
        }
        let d = detect_and_decode(&le);
        assert_eq!(d.encoding, EncodingId::Utf16Le);
        assert_eq!(d.text, s);

        let mut be = vec![0xFE, 0xFF];
        for u in s.encode_utf16() {
            be.extend_from_slice(&u.to_be_bytes());
        }
        let d = detect_and_decode(&be);
        assert_eq!(d.encoding, EncodingId::Utf16Be);
        assert_eq!(d.text, s);
    }

    #[test]
    fn gb18030_detected_when_not_utf8() {
        let (encoded, _, _) = GB18030.encode("中文测试，对镜");
        let d = detect_and_decode(&encoded);
        assert_eq!(d.encoding, EncodingId::Gb18030);
        assert_eq!(d.text, "中文测试，对镜");
    }

    #[test]
    fn latin1_fallback() {
        // "café" in Latin-1 is invalid UTF-8 and invalid GB18030 (0xE9 followed by end)
        let bytes = [b'c', b'a', b'f', 0xE9];
        let d = detect_and_decode(&bytes);
        assert_eq!(d.encoding, EncodingId::Latin1);
        assert_eq!(d.text, "café");
    }

    #[test]
    fn decode_with_manual_switch() {
        let (encoded, _, _) = GB18030.encode("对镜");
        let d = decode_with(&encoded, EncodingId::Gb18030);
        assert_eq!(d.text, "对镜");
        assert!(!d.had_errors);
    }

    #[test]
    fn binary_sniffing() {
        assert!(!is_binary(b""));
        assert!(!is_binary("普通文本 text\nline 2".as_bytes()));
        assert!(is_binary(&[
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00
        ]));
        assert!(is_binary(&[0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]));
        // 带 UTF-16 BOM 的文本不应被判为二进制
        let mut utf16 = vec![0xFF, 0xFE];
        for u in "abc".encode_utf16() {
            utf16.extend_from_slice(&u.to_le_bytes());
        }
        assert!(!is_binary(&utf16));
    }
}
