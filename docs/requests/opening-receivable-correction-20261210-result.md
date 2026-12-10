# 導入前未収の履歴付き訂正

依頼記録: `docs/requests/opening-receivable-correction-20261210.json`
対象ID: WAP-0111

| ID | 対応結果 | 証拠・残る作業 | 実機確認 |
| --- | --- | --- | --- |
| WAP-0111 | 部分完了 | `src/domain.js` `src/collection-workflow.js` `src/collection-validation.js` と新DB検証で、誤った導入前未収の原本を保持して訂正履歴から有効残高を再計算。現金原本・その他の未収は変えない。隔離試験に成功。CI、公開前のmigration適用検討、本番revision再照合、本人の復旧承認と実機確認が残る。 | 未確認 |

本番の金銭データはこのPRで変更しない。具体的な対象者・金額・識別子を公開資料へ転記しない。
