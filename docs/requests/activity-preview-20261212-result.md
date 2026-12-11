依頼記録: docs/requests/activity-preview-20261212.json
対象ID: WAP-0040
今回対象外のID: なし
台帳未反映の要望: なし

| ID | 対応結果 | 証拠・残る作業 | 実機確認 |
| --- | --- | --- | --- |
| WAP-0040 | 部分完了 | `src/orders.jsx` で注文回の直近3件を初期表示し、必要なとき20件まで表示・折りたたみ可能にした。`tests/round-activity.test.js` は保存成功・権限を確認し、`tests/browser/workflow.spec.js` は初期表示と折りたたみを確認。本人の通常業務と実機の確認は未了。 | 未確認 |

共有アカウントは個人名と推定しない。保存処理・DB関数・本番データは変更しない。
