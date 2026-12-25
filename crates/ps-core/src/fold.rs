//! 折叠相同行：查找连续相同行区段（> 阈值），按展开状态生成视图索引，并重映射差异导航用的 hunk。

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::diff::{DiffRow, Hunk, RowKind};

/// 连续相同行超过该值时折叠为一条「已折叠 N 行相同内容」。
pub const FOLD_SAME_THRESHOLD: usize = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoldSpan {
    /// 在原始 rows 中的起始下标（含）。
    pub start: usize,
    /// 被折叠的相同行数量。
    pub len: usize,
}

/// 折叠视图中的一项。`Fold` 本身占一行视图位置；
/// 展开时其后追加被隐藏的相同行。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewItem {
    /// 原始 rows 下标。
    Row(usize),
    Fold {
        fold_id: usize,
        span: FoldSpan,
        expanded: bool,
    },
}

/// 找出所有「连续相同行且长度 > threshold」的区段。
pub fn find_fold_spans(rows: &[DiffRow], threshold: usize) -> Vec<FoldSpan> {
    let mut spans = Vec::new();
    let mut i = 0;
    while i < rows.len() {
        if rows[i].kind != RowKind::Same {
            i += 1;
            continue;
        }
        let start = i;
        while i < rows.len() && rows[i].kind == RowKind::Same {
            i += 1;
        }
        let len = i - start;
        if len > threshold {
            spans.push(FoldSpan { start, len });
        }
    }
    spans
}

/// 生成视图项，并返回「原始 row 下标 → 视图下标」映射（折叠隐藏的相同行为 None）。
pub fn build_view(
    row_count: usize,
    folds: &[FoldSpan],
    expanded: &BTreeSet<usize>,
) -> (Vec<ViewItem>, Vec<Option<usize>>) {
    let mut items = Vec::with_capacity(row_count + folds.len());
    let mut orig_to_view: Vec<Option<usize>> = vec![None; row_count];
    let mut fold_index = 0usize;
    let mut row = 0usize;

    while row < row_count {
        if fold_index < folds.len() && row == folds[fold_index].start {
            let span = folds[fold_index];
            let is_expanded = expanded.contains(&fold_index);
            items.push(ViewItem::Fold {
                fold_id: fold_index,
                span,
                expanded: is_expanded,
            });
            if is_expanded {
                for (hidden, slot) in orig_to_view
                    .iter_mut()
                    .enumerate()
                    .skip(span.start)
                    .take(span.len)
                {
                    *slot = Some(items.len());
                    items.push(ViewItem::Row(hidden));
                }
            }
            row += span.len;
            fold_index += 1;
        } else {
            orig_to_view[row] = Some(items.len());
            items.push(ViewItem::Row(row));
            row += 1;
        }
    }

    (items, orig_to_view)
}

/// 把原始行坐标下的 hunk 映射到折叠视图坐标（差异行永远不会被折叠）。
pub fn remap_hunks(hunks: &[Hunk], orig_to_view: &[Option<usize>]) -> Vec<Hunk> {
    hunks
        .iter()
        .map(|hunk| {
            let start = orig_to_view
                .get(hunk.start)
                .and_then(|v| *v)
                .unwrap_or(hunk.start);
            let end = orig_to_view
                .get(hunk.end)
                .and_then(|v| *v)
                .unwrap_or(hunk.end);
            Hunk {
                start,
                end,
                added: hunk.added,
                deleted: hunk.deleted,
                modified: hunk.modified,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn same_row(n: usize) -> DiffRow {
        DiffRow {
            kind: RowKind::Same,
            left_line: Some(n),
            right_line: Some(n),
            left: Some(format!("line {n}")),
            right: Some(format!("line {n}")),
        }
    }

    fn modified_row(n: usize) -> DiffRow {
        DiffRow {
            kind: RowKind::Modified,
            left_line: Some(n),
            right_line: Some(n),
            left: Some(format!("old {n}")),
            right: Some(format!("new {n}")),
        }
    }

    fn sample() -> Vec<DiffRow> {
        // 8 same, 1 modified, 3 same, 1 modified, 2 same
        let mut rows = Vec::new();
        for i in 0..8 {
            rows.push(same_row(i + 1));
        }
        rows.push(modified_row(9));
        for i in 0..3 {
            rows.push(same_row(10 + i));
        }
        rows.push(modified_row(13));
        for i in 0..2 {
            rows.push(same_row(14 + i));
        }
        rows
    }

    #[test]
    fn threshold_is_strictly_greater_than_six() {
        let six: Vec<DiffRow> = (0..6).map(same_row).collect();
        assert!(find_fold_spans(&six, FOLD_SAME_THRESHOLD).is_empty());

        let seven: Vec<DiffRow> = (0..7).map(same_row).collect();
        let spans = find_fold_spans(&seven, FOLD_SAME_THRESHOLD);
        assert_eq!(spans, vec![FoldSpan { start: 0, len: 7 }]);
    }

    #[test]
    fn finds_runs_only_above_threshold() {
        let rows = sample();
        let spans = find_fold_spans(&rows, FOLD_SAME_THRESHOLD);
        assert_eq!(spans, vec![FoldSpan { start: 0, len: 8 }]);
    }

    #[test]
    fn collapsed_view_hides_same_rows_and_keeps_mapping() {
        let rows = sample();
        let folds = find_fold_spans(&rows, FOLD_SAME_THRESHOLD);
        let (items, map) = build_view(rows.len(), &folds, &BTreeSet::new());

        // 1 fold + 1 modified + 3 same + 1 modified + 2 same = 8
        assert_eq!(items.len(), 8);
        assert!(matches!(
            items[0],
            ViewItem::Fold {
                fold_id: 0,
                expanded: false,
                ..
            }
        ));
        assert_eq!(map[0], None);
        assert_eq!(map[7], None);
        assert_eq!(map[8], Some(1));
        assert_eq!(map[12], Some(5));
        assert_eq!(map[13], Some(6));
        assert_eq!(map[14], Some(7));
    }

    #[test]
    fn expanded_view_restores_rows_and_shifts_hunks() {
        let rows = sample();
        let folds = find_fold_spans(&rows, FOLD_SAME_THRESHOLD);
        let expanded: BTreeSet<usize> = [0usize].into_iter().collect();
        let (items, map) = build_view(rows.len(), &folds, &expanded);

        // fold + 8 rows + 1 modified + 3 same + 1 modified + 2 same = 16
        assert_eq!(items.len(), 16);
        assert!(matches!(
            items[0],
            ViewItem::Fold {
                fold_id: 0,
                expanded: true,
                ..
            }
        ));
        assert_eq!(map[0], Some(1));
        assert_eq!(map[8], Some(9));
        assert_eq!(map[13], Some(14));

        let hunks = vec![
            Hunk {
                start: 8,
                end: 8,
                added: 0,
                deleted: 0,
                modified: 1,
            },
            Hunk {
                start: 13,
                end: 13,
                added: 0,
                deleted: 0,
                modified: 1,
            },
        ];
        let collapsed = remap_hunks(&hunks, &build_view(rows.len(), &folds, &BTreeSet::new()).1);
        assert_eq!(collapsed[0].start, 1);
        assert_eq!(collapsed[1].start, 6);

        let open = remap_hunks(&hunks, &map);
        assert_eq!(open[0].start, 9);
        assert_eq!(open[1].start, 14);
    }
}
