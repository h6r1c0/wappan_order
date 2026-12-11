依頼記録: docs/requests/print-audit-20261212.json
対象ID: WAP-0045, WAP-0046, WAP-0047
今回対象外のID: WAP-0040（未統合PR #61）
台帳未反映の要望: なし

| ID | 対応結果 | 証拠・残る作業 | 実機確認 |
| --- | --- | --- | --- |
| WAP-0045 | 部分完了 | `src/orders.jsx` の見出し横の入口と文言を確認。iPhoneでの視認性と大きさは未確認。 | 未確認 |
| WAP-0046 | 部分完了 | `src/print-pdf.js` `tests/print-pdf.test.js` で印刷PDFの敬称一回・元モデル不変・A4を確認。実紙の可読性は未確認。 | 未確認 |
| WAP-0047 | 部分完了 | `src/print-prep.jsx` `src/print-preview.js` `tests/browser/print-webkit.spec.js` の同一入口と再試行を照合。黒画面の原因特定とiPhone実表示は未解決で継続。 | 未確認（2026-11-23黒いプレビューの報告） |

本番データと実際の個人別取引記録は変更・転記しない。
