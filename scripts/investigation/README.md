# 調査用スクリプト（段 A・C）

サイトの画面を調べるときに使った道具。`ita` の本体（`src/`）は使っていない（読み取りの JS の `src/calendar.ts` だけ、一部が参照している）。
動かすと、実サイトに接続する。決まりは `CLAUDE.md` のとおり（確定ボタン・付帯予約ボタンは押さない。画面を移る前に待つ）。

- `explore.ts`: 1 画面を `runs/explore/` に、スクリーンショット・HTML・押せるものの一覧（JSON）で保存する。
- `browser-keep.ts`（ゲスト）/ `npm start -- login --keep`（ログイン後）で、ブラウザを開いたままにし（CDP のポート 9222）、`step.ts` などで 1 操作ずつ進める。
- `step.ts`: 開いたままのブラウザで、1 つ操作して dump する（`link:` `row:` `rows:` `btn:` `cal:`）。
- `click-cell.ts` / `cal-open.ts` / `cal-alts.ts`: カレンダーの 1 マスを押す／申込める「空」を出す／マスの状態を数える。
- `list-pages.ts`: 予約一覧を読む（12・2027 年の行だけ出す）。`cookies.ts`: cookie の名前と有効期限だけを出す（値は出さない）。
- `state-test.ts` / `browser-quit.ts` / `browser-close.ts` / `cal-structure.ts` / `probe.ts`: 一度きりの確認用。
