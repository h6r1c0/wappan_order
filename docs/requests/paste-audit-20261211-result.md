依頼記録: docs/requests/paste-audit-20261211.json
対象ID: WAP-0014, WAP-0015, WAP-0016, WAP-0017
今回対象外のID: なし
台帳未反映の要望: なし

| ID | 対応結果 | 証拠・残る作業 | 実機確認 |
| --- | --- | --- | --- |
| WAP-0014 | 部分完了 | `src/batch-import.js` と `tests/import-hold-diff.test.js`・DB試験で保留原文と注文の分離を確認。実物LINE原文からの後続請求・発注は未確認。 | 未確認 |
| WAP-0015 | 部分完了 | `pasteRows`・`pasteImports` と `tests/import-hold-database.test.js` で重複・再読込・古いrevisionを確認。実機の通信断からの再試行は未確認。 | 未確認 |
| WAP-0016 | 部分完了 | `src/batch-import.jsx` と既存画面試験で保留件数・行・再開入口を確認。iPhone上での発見しやすさと読みやすさは未確認。 | 未確認 |
| WAP-0017 | 部分完了 | `src/line-import.js` と `tests/import-hold-diff.test.js` で近い候補・販売単位違いの拒否を確認。実物表記とiPhone実機は未確認。 | 不合格（旧画面。新画面未確認） |

詳細は `docs/VERIFICATION.md` の引き継ぎ後の追加監査節。今回、本番データ・原本・認証情報に変更なし。
