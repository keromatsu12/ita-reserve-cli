# docs

| 文書 | 書くこと |
| --- | --- |
| [design.md](design.md) | 設計書。目的・要件・構成・主な処理・確定ボタンを守る仕組み・テスト・未決事項（Q-xx）・設計判断（D-xx）・法令と規約の確認 |
| [site-notes.md](site-notes.md) | ITA-リザーブの画面の調査メモ（画面ごとの CGI・ボタンの alt・マスの状態） |

使い方は [README](../README.md)、作業の決まりは [CLAUDE.md](../CLAUDE.md)。

## コードを変えたら、どこを直すか

| 変えたもの | 直す文書 |
| --- | --- |
| コマンド・オプション・終了コード | README、design.md の §2（増減したとき）・§6.5 |
| モジュール・関数の役割 | design.md の §3・§6 |
| 設定の項目（`config/*.yaml`） | README の「設定の書き方」、design.md の §5 |
| 確定ボタンまわり | design.md の §7、`tests/submit.test.ts` |
| テストの件数・観点 | design.md の §8 |
| 画面について分かったこと | site-notes.md。知らない alt もここに足す |
| サイトへのアクセスの仕方（待ち・並列・回数・時刻） | design.md の §12（法令と規約の確認） |
| 方針を決めた / 未決が決まった | design.md の §11 に D-xx を足し、§10 から Q-xx を消す |

直したら、design.md の冒頭の「版」の日付を変える。
