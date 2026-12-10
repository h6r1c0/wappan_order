依頼記録: docs/requests/collection-cash-view-20261211.json
対象ID: WAP-0114
今回対象外のID: WAP-0111（個別復旧は実機確認済み。横断検査は別途継続）
台帳未反映の要望: なし

| ID | 対応結果 | 証拠・残る作業 | 実機確認 |
| --- | --- | --- | --- |
| WAP-0114 | 部分完了 | `src/receipt-cash.js` `src/receipt-cash.jsx` `tests/collection-cash-view.test.js` `tests/browser/collection-cash-view.spec.js`。精算済みの過去分を通常合計から外し、まとめ集金・預かり充当・おやつ請求訂正を区別する表示を隔離実装。単体・DB 234成功、既存2スキップ、ビルド成功。Chromium・WebKit試験はCI待ち。公開・本人iPhone実機確認も未完了。 | 未確認 |

本番workspace、現金・請求・充当・訂正・支払・年度計算は変更しない。既存の全期間の受取履歴は折りたたみで参照し、充当と返金の編集動線は保持する。PR #50の未統合成果を巻き戻さない。
