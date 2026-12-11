依頼記録: docs/requests/settlement-audit-20261212.json
対象ID: WAP-0035, WAP-0036, WAP-0037, WAP-0039
今回対象外のID: WAP-0101（PR #50から隔離した修正）
台帳未反映の要望: なし

| ID | 対応結果 | 証拠・残る作業 | 実機確認 |
| --- | --- | --- | --- |
| WAP-0035 | 部分完了 | `src/domain.js` `src/orders.jsx` `tests/domain.test.js` で原価条件と結果カードを照合。利益最終額と表示の本人受入は未確認。 | 不合格（2026-11-06旧画面の結果表示。新たな合格なし） |
| WAP-0036 | 部分完了 | `src/round-progress.js` `tests/round-progress.test.js` で納品・精算と集金を分離。通常操作の手数と実機は未確認。 | 未確認 |
| WAP-0037 | 部分完了 | `src/orders.jsx` `src/style.css` と終了・繰越回帰を確認。色の実機識別と一覧／詳細の全段階は未確認。 | 未確認 |
| WAP-0039 | 部分完了 | `src/reports.jsx` `tests/domain.test.js` で検証表示と保存区分の不変を確認。手入力実績との実照合は未確認。 | 未確認 |

詳細と監査区分は `docs/VERIFICATION.md`。本番データは変更しない。
