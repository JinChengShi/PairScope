//! 行级 diff：Patience 唯一定位锚点（行哈希加速）+ Myers 处理间隙，
//! 生成左右对齐的 DiffRow 列表与可导航的 Hunk。相邻的删除与新增会配对为 Modified。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use similar::{ChangeTag, TextDiff};

/// 相邻差异之间允许的相同行数：不超过该值时合并进同一个 hunk。
pub const HUNK_MERGE_GAP: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RowKind {
    Same,
    Added,
    Deleted,
    Modified,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRow {
    pub kind: RowKind,
    /// 左侧 1-based 行号；新增行为 None。
    pub left_line: Option<usize>,
    /// 右侧 1-based 行号；删除行为 None。
    pub right_line: Option<usize>,
    pub left: Option<String>,
    pub right: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    /// 起始差异行在 rows 中的下标（含）。
    pub start: usize,
    /// 结束差异行在 rows 中的下标（含）。
    pub end: usize,
    pub added: usize,
    pub deleted: usize,
    pub modified: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffStats {
    pub same: usize,
    pub added: usize,
    pub deleted: usize,
    pub modified: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffResult {
    pub rows: Vec<DiffRow>,
    pub hunks: Vec<Hunk>,
    pub stats: DiffStats,
}

fn flush_block(
    rows: &mut Vec<DiffRow>,
    deleted: &mut Vec<(usize, String)>,
    inserted: &mut Vec<(usize, String)>,
) {
    let del_items = std::mem::take(deleted);
    let ins_items = std::mem::take(inserted);
    let mut del_iter = del_items.into_iter();
    let mut ins_iter = ins_items.into_iter();
    loop {
        match (del_iter.next(), ins_iter.next()) {
            (Some((li, lt)), Some((ri, rt))) => rows.push(DiffRow {
                kind: RowKind::Modified,
                left_line: Some(li + 1),
                right_line: Some(ri + 1),
                left: Some(lt),
                right: Some(rt),
            }),
            (Some((li, lt)), None) => rows.push(DiffRow {
                kind: RowKind::Deleted,
                left_line: Some(li + 1),
                right_line: None,
                left: Some(lt),
                right: None,
            }),
            (None, Some((ri, rt))) => rows.push(DiffRow {
                kind: RowKind::Added,
                left_line: None,
                right_line: Some(ri + 1),
                left: None,
                right: Some(rt),
            }),
            (None, None) => break,
        }
    }
}

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// 行哈希 → 唯一出现位置（下标）；出现多次记为 -1。
fn unique_index(hashes: &[u64]) -> HashMap<u64, isize> {
    let mut map: HashMap<u64, isize> = HashMap::with_capacity(hashes.len());
    for (idx, &hash) in hashes.iter().enumerate() {
        match map.get_mut(&hash) {
            None => {
                map.insert(hash, idx as isize);
            }
            Some(pos) => *pos = -1,
        }
    }
    map
}

/// Patience 锚点：左右两侧都只出现一次且内容相同的行，取右侧下标的最长递增子序列。
fn find_anchors(
    left: &[String],
    right: &[String],
    left_hashes: &[u64],
    right_hashes: &[u64],
) -> Vec<(usize, usize)> {
    let left_unique = unique_index(left_hashes);
    let right_unique = unique_index(right_hashes);

    let mut candidates: Vec<(usize, usize)> = Vec::new();
    for (i, &hash) in left_hashes.iter().enumerate() {
        if left_unique.get(&hash) != Some(&(i as isize)) {
            continue;
        }
        if let Some(&j) = right_unique.get(&hash) {
            if j >= 0 {
                let j = j as usize;
                // 校验真实内容，消除哈希碰撞影响
                if left[i] == right[j] {
                    candidates.push((i, j));
                }
            }
        }
    }

    // 对 right 下标做最长递增子序列（O(n log n)）
    let mut tails: Vec<usize> = Vec::new();
    let mut prev: Vec<Option<usize>> = vec![None; candidates.len()];
    for (ci, &(_, j)) in candidates.iter().enumerate() {
        let pos = tails.partition_point(|&t| candidates[t].1 < j);
        if pos > 0 {
            prev[ci] = Some(tails[pos - 1]);
        }
        if pos == tails.len() {
            tails.push(ci);
        } else {
            tails[pos] = ci;
        }
    }

    let mut anchors: Vec<(usize, usize)> = Vec::new();
    if let Some(&last) = tails.last() {
        let mut cursor = last;
        loop {
            anchors.push(candidates[cursor]);
            match prev[cursor] {
                Some(p) => cursor = p,
                None => break,
            }
        }
        anchors.reverse();
    }
    anchors
}

/// 对一个无唯一锚点的区间使用 Myers diff（区间通常很小）。
fn diff_gap(
    rows: &mut Vec<DiffRow>,
    left: &[String],
    right: &[String],
    l_start: usize,
    l_end: usize,
    r_start: usize,
    r_end: usize,
) {
    if l_start == l_end && r_start == r_end {
        return;
    }
    if l_start == l_end {
        for (offset, text) in right[r_start..r_end].iter().enumerate() {
            rows.push(DiffRow {
                kind: RowKind::Added,
                left_line: None,
                right_line: Some(r_start + offset + 1),
                left: None,
                right: Some(text.clone()),
            });
        }
        return;
    }
    if r_start == r_end {
        for (offset, text) in left[l_start..l_end].iter().enumerate() {
            rows.push(DiffRow {
                kind: RowKind::Deleted,
                left_line: Some(l_start + offset + 1),
                right_line: None,
                left: Some(text.clone()),
                right: None,
            });
        }
        return;
    }

    let left_sub: Vec<&str> = left[l_start..l_end].iter().map(String::as_str).collect();
    let right_sub: Vec<&str> = right[r_start..r_end].iter().map(String::as_str).collect();
    let diff = TextDiff::from_slices(&left_sub, &right_sub);
    let mut deleted: Vec<(usize, String)> = Vec::new();
    let mut inserted: Vec<(usize, String)> = Vec::new();
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Equal => {
                flush_block(rows, &mut deleted, &mut inserted);
                let li = l_start + change.old_index().unwrap_or(0);
                let ri = r_start + change.new_index().unwrap_or(0);
                let text = change.value().to_string();
                rows.push(DiffRow {
                    kind: RowKind::Same,
                    left_line: Some(li + 1),
                    right_line: Some(ri + 1),
                    left: Some(text.clone()),
                    right: Some(text),
                });
            }
            ChangeTag::Delete => {
                let li = l_start + change.old_index().unwrap_or(0);
                deleted.push((li, change.value().to_string()));
            }
            ChangeTag::Insert => {
                let ri = r_start + change.new_index().unwrap_or(0);
                inserted.push((ri, change.value().to_string()));
            }
        }
    }
    flush_block(rows, &mut deleted, &mut inserted);
}

/// 对两段已切分的文本行做行级 diff。
pub fn diff_lines(left: &[String], right: &[String]) -> DiffResult {
    let left_hashes: Vec<u64> = left.iter().map(|line| fnv1a(line.as_bytes())).collect();
    let right_hashes: Vec<u64> = right.iter().map(|line| fnv1a(line.as_bytes())).collect();
    let anchors = find_anchors(left, right, &left_hashes, &right_hashes);

    let mut rows: Vec<DiffRow> = Vec::with_capacity(left.len().max(right.len()) + 8);
    let mut l_cursor = 0usize;
    let mut r_cursor = 0usize;

    for (ai, aj) in anchors {
        diff_gap(&mut rows, left, right, l_cursor, ai, r_cursor, aj);
        rows.push(DiffRow {
            kind: RowKind::Same,
            left_line: Some(ai + 1),
            right_line: Some(aj + 1),
            left: Some(left[ai].clone()),
            right: Some(right[aj].clone()),
        });
        l_cursor = ai + 1;
        r_cursor = aj + 1;
    }
    diff_gap(
        &mut rows,
        left,
        right,
        l_cursor,
        left.len(),
        r_cursor,
        right.len(),
    );

    let mut stats = DiffStats::default();
    for row in &rows {
        match row.kind {
            RowKind::Same => stats.same += 1,
            RowKind::Added => stats.added += 1,
            RowKind::Deleted => stats.deleted += 1,
            RowKind::Modified => stats.modified += 1,
        }
    }

    let mut hunks: Vec<Hunk> = Vec::new();
    let mut last_diff_index: Option<usize> = None;
    for (idx, row) in rows.iter().enumerate() {
        if row.kind == RowKind::Same {
            continue;
        }
        let start_new = match last_diff_index {
            None => true,
            Some(prev) => idx.saturating_sub(prev + 1) > HUNK_MERGE_GAP,
        };
        if start_new {
            hunks.push(Hunk {
                start: idx,
                end: idx,
                added: 0,
                deleted: 0,
                modified: 0,
            });
        }
        if let Some(hunk) = hunks.last_mut() {
            hunk.end = idx;
            match row.kind {
                RowKind::Added => hunk.added += 1,
                RowKind::Deleted => hunk.deleted += 1,
                RowKind::Modified => hunk.modified += 1,
                RowKind::Same => {}
            }
        }
        last_diff_index = Some(idx);
    }

    DiffResult { rows, hunks, stats }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(text: &str) -> Vec<String> {
        text.lines().map(str::to_owned).collect()
    }

    #[test]
    fn identical_inputs_produce_only_same_rows() {
        let a = lines("alpha\nbeta\ngamma");
        let r = diff_lines(&a, &a);
        assert_eq!(r.stats.same, 3);
        assert_eq!(r.stats.added + r.stats.deleted + r.stats.modified, 0);
        assert!(r.hunks.is_empty());
        assert!(r.rows.iter().all(|row| row.kind == RowKind::Same));
    }

    #[test]
    fn pure_insert_and_delete() {
        let a = lines("a\nb");
        let b = lines("a\nx\nb");
        let r = diff_lines(&a, &b);
        assert_eq!(r.stats.added, 1);
        assert_eq!(r.stats.same, 2);
        let added = r
            .rows
            .iter()
            .find(|row| row.kind == RowKind::Added)
            .unwrap();
        assert_eq!(added.right_line, Some(2));
        assert_eq!(added.left_line, None);
        assert_eq!(added.right.as_deref(), Some("x"));

        let r2 = diff_lines(&b, &a);
        assert_eq!(r2.stats.deleted, 1);
        let deleted = r2
            .rows
            .iter()
            .find(|row| row.kind == RowKind::Deleted)
            .unwrap();
        assert_eq!(deleted.left_line, Some(2));
        assert_eq!(deleted.right_line, None);
    }

    #[test]
    fn replaced_line_becomes_modified_pair() {
        let a = lines("a\nold\nb");
        let b = lines("a\nnew\nb");
        let r = diff_lines(&a, &b);
        assert_eq!(r.stats.modified, 1);
        assert_eq!(r.stats.added, 0);
        assert_eq!(r.stats.deleted, 0);
        let m = r
            .rows
            .iter()
            .find(|row| row.kind == RowKind::Modified)
            .unwrap();
        assert_eq!(m.left_line, Some(2));
        assert_eq!(m.right_line, Some(2));
        assert_eq!(m.left.as_deref(), Some("old"));
        assert_eq!(m.right.as_deref(), Some("new"));
    }

    #[test]
    fn unequal_replace_block_splits_modified_and_extra() {
        let a = lines("x\none\ntwo\ny");
        let b = lines("x\nuno\ny");
        let r = diff_lines(&a, &b);
        assert_eq!(r.stats.modified, 1);
        assert_eq!(r.stats.deleted, 1);
        assert_eq!(r.stats.added, 0);
    }

    #[test]
    fn hunks_merge_when_gap_within_threshold() {
        let a: Vec<String> = (0..20).map(|i| format!("line {i}")).collect();
        let mut b = a.clone();
        b[2] = "changed 2".into();
        b[5] = "changed 5".into(); // gap = 2 same rows → same hunk
        b[15] = "changed 15".into(); // far → new hunk
        let r = diff_lines(&a, &b);
        assert_eq!(r.stats.modified, 3);
        assert_eq!(r.hunks.len(), 2);
        assert_eq!(r.hunks[0].modified, 2);
        assert_eq!(r.hunks[1].modified, 1);
    }

    #[test]
    fn repeated_lines_do_not_need_unique_anchors() {
        let a = lines("}\n}\n}\nfoo\n}\n}");
        let b = lines("}\n}\nbar\n}\n}");
        let r = diff_lines(&a, &b);
        assert!(r.stats.modified >= 1 || r.stats.deleted + r.stats.added >= 1);
        assert_eq!(
            r.rows.len(),
            r.stats.same + r.stats.added + r.stats.deleted + r.stats.modified
        );
    }
}
