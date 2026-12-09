import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { type ApplicationResult, type BookOutput, loginLeadMinutes, runBook } from './book.ts';
import { checkWishes } from './check.ts';
import { type SiteConfig, loadFacilityConfig, loadSiteConfig } from './config.ts';
import { loadCredentials } from './credentials.ts';
import { login } from './login.ts';
import { type ParseResult, parseWishes } from './parse.ts';
import { siteRunWindowError } from './runWindow.ts';
import type { AuthMode } from './site/auth.ts';
import { BlockedError, LoginError, timestamp } from './site/session.ts';
import { filterForPeople, filterSuggestRows, formatSuggestions, mirrorFirst, summarize, wishFileOf, withMirrorLabels } from './suggest.ts';
import { epochInZone, formatTable, parseAtTime, todayIn, weekdayOf } from './util.ts';

const USAGE = `使い方:
  ita parse <ファイル>                       LINE のテキスト（- か省略で標準入力）を、希望の一覧にして JSON で出す
  ita check <ファイル> [--login] [--json]    空きを照会し、希望ごとの結果を表で出す。ゲストの「空き」は、いま申込めるとは限らない。
                                             --login を付けると、ログインして読み、申込める「空き」と「申込対象外」を分ける
  ita suggest <ファイル> [--guest] [--json] [--people N | --half | --full] [--min N] [--mirror] [--out ファイル]
                                             日付と時間帯の行を照会し、日付・時間帯ごとに「取れそうな施設」をまとめて出す。
                                             @施設を省いた行は設定の全部の部屋、書いた行はその施設だけを見る。初期はログインして読む。
                                             取れそうな枠を book 用のファイル（初期は wishes/suggest-<日時>.txt）に書き出す
  ita login [--keep]                       ブラウザを開き、手でログインしたあとのセッションを storage/state.json に保存する
  ita book <ファイル> [--attendees N]        ログインして、希望の枠を料金確認の画面まで進め、希望と突き合わせて止まる（確定しない）
  ita book <ファイル> --submit               全項目が一致した申込だけ、確定ボタンを押す（予約が確定し、支払いの義務が出る）
  ita book <ファイル> --at HH:MM             その時刻まで待ってから始める（先着の開始時刻用。5 分前にログインしておく）
希望の書き方（1 行に 1 つ）:
  2/20(土)18:00-21:30 @板橋第1               時刻は 夜・昼・朝・終日・午前・午後・夜間 とも書ける（例: 2/20(土)夜 @板橋第1）
  2/20(土)夜 @板橋第1 / 志村第2              「/」で第 2 希望。左から順に試して、取れた 1 つだけを申込む
  2/20(土)夜 @板橋第1 + 板橋第2              「+」で一緒に取る。全部取れるときだけ申込む（「半面」の第１・第２など）
共通: --headed          ブラウザを画面に出す（.env が無いときの手でのログインでは、自動で出る）
      --manual-login    .env を使わず、ブラウザで手でログインする（--login / book のとき）
      --max N           book: 1 回の実行で確定する枠の数の上限（初期値は希望の件数）
      --max-total 円    book: 合計金額の上限。超えると不一致にする
      --people N        suggest: 人数から探し方を決める。config/site.yaml の smallGroupMax（15）名までは --half、
                        それより多ければ --full。どちらも定員が N 名より少ない施設は除く
      --min N           suggest: 定員が N 名以上の施設だけを出す
      --half            suggest: 「半面」（第１・第２）の施設だけを出す（少人数のとき）
      --full            suggest: 全面で使える施設だけを出す。「半面」は第１・第２が両方空いているときだけ、まとめて出す
      --mirror          suggest: 鏡ありの施設だけを出す（config/facilities.yaml の mirror: true）
      --today YYYY-MM-DD  今日の日付を決める（年の推定に使う。テスト用）
動かしてよい時間: check / suggest / book / login は、config/site.yaml の runWindow（いまの設定は 09:00〜24:00。土日・祝日も動く）の外では、サイトにつながずに止まる`;

function readInput(file: string | undefined): string {
  if (!file || file === '-') return fs.readFileSync(0, 'utf8');
  return fs.readFileSync(file, 'utf8');
}

/** 読み取りの結果を標準エラーに出す。エラーがあれば true。 */
function reportParse(result: ParseResult): boolean {
  for (const s of result.skipped) console.error(`飛ばした行: ${s.line} 行目「${s.text}」（枠として読めません）`);
  for (const e of result.errors) console.error(`エラー: ${e.line} 行目「${e.text}」 ${e.message}`);
  return result.errors.length > 0;
}

/**
 * その時刻（epoch ms）が、動かしてよい時間（runWindow）の外なら、知らせて true を返す。サイトにはつながない。
 * 土日・祝日と夜中（初期値は 0:00〜9:00）に動かさないのは、このツールの決まり（docs/design.md の 12）。
 */
function outsideRunWindow(site: SiteConfig, ms: number, what: string): boolean {
  const reason = siteRunWindowError(ms, site);
  if (!reason) return false;
  const w = site.runWindow;
  console.error(`${what}が、動かしてよい時間の外です（${reason}）。サイトにはつないでいません。動かせるのは${w.weekdaysOnly ? '平日の' : ''} ${w.start}〜${w.end} です（config/site.yaml の runWindow）。`);
  return true;
}

/** ログインの入り方。.env があればフォームから、無い（または --manual-login）なら手で。値は表示しない。 */
function authFor(manual: boolean | undefined): AuthMode {
  if (manual) return { kind: 'login', creds: null };
  const creds = loadCredentials();
  if (!creds) console.error('.env に ITA_USER_ID と ITA_PASSWORD が無いので、ブラウザで手でログインします。');
  return { kind: 'login', creds };
}

const slotLabel = (w: { date: string; start: string; end: string; room: string }) => `${w.date}(${weekdayOf(w.date)}) ${w.start}-${w.end} ${w.room}`;

function printApplication(r: ApplicationResult, submitMode: boolean) {
  const choice = r.plan.wishes[0]?.choice ?? 0;
  console.log(`\n■ ${r.plan.room}（表示 ${r.plan.start} から${choice > 0 ? `。第 ${choice + 1} 希望` : ''}）`);
  for (const s of r.skipped) console.log(`  飛ばした枠: ${slotLabel(s.wish)} … ${s.reason}`);
  if (!r.confirm) {
    console.log('  選べた枠が無いので、申込を進めていません。');
    return;
  }
  console.log(
    formatTable(
      ['項目', '希望', '画面', '結果'],
      r.confirm.checks.map((c) => [c.item, c.expected, c.actual, c.ok ? '一致' : '不一致']),
    ).replace(/^/gm, '  '),
  );
  console.log(`  料金確認のスクリーンショット: ${r.confirm.screenshot}`);
  if (!r.confirm.ok) {
    console.log(submitMode ? '  → 不一致があります。確定ボタンは押していません。' : '  → 不一致があります。確定してはいけません。');
  } else if (!submitMode) {
    console.log('  → すべて一致しました。確定画面で止めました（確定していません）。');
  }
  if (r.submit?.status === 'done') {
    console.log('  → すべて一致したので、確定ボタンを押しました。');
    console.log(`  予約完了のスクリーンショット: ${r.submit.result.screenshot}`);
    if (r.submit.result.dueLines.length) for (const l of r.submit.result.dueLines) console.log(`  支払いなどの案内: ${l}`);
    else console.log('  予約完了の画面に、支払期限の案内は見つかりませんでした（口座振替の登録があれば、期限は出ません）。');
  } else if (r.submit?.status === 'stopped') {
    console.log(`  → ${r.submit.reason}。`);
  }
}

/** book の結果を表にして出す。戻り値は終了コード。 */
function printBook(out: BookOutput, provisionalDays: number): number {
  const submitMode = out.mode === 'submit';
  let code = 0;
  console.log(submitMode ? '（--submit あり。全項目が一致した申込だけ、確定ボタンを押しました）' : '（--submit なし。確定ボタンは押していません）');
  if (out.timing) {
    const t = out.timing;
    console.log(`\n■ 開始時刻（--at ${t.target}）`);
    console.log(`  ログイン完了 ${t.loginDone}／開始 ${t.started}／最初の料金確認に到着 ${t.reachedConfirm ?? '（着いていません）'}（サーバーの時計。PC との差 ${(t.offsetMs / 1000).toFixed(2)} 秒、標本 ${t.samples} 件）`);
  }
  for (const r of out.results) printApplication(r, submitMode);
  // 第 2 希望・一緒に取る枠を書いたときは、希望ごとに、どれが取れたかをまとめる
  if (out.requests.some((q) => q.choices.length > 1 || q.choices.some((c) => c.includes(' + ')))) {
    console.log('\n■ 希望ごとの結果');
    for (const q of out.requests) {
      const got = q.chosen === null ? 'どれも取れない' : `第 ${q.chosen + 1} 希望（${q.choices[q.chosen]}）を選べた（料金確認まで進めた）`;
      console.log(`  ${q.label}（${q.sourceLine} 行目）: ${got}。希望: ${q.choices.map((c, i) => `${i + 1}. ${c}`).join(' / ')}（${q.tried} つ目まで試した）`);
    }
  }
  for (const r of out.results) {
    if (r.confirm && !r.confirm.ok) code = 1;
  }

  console.log('\n■ 予約一覧の確認');
  if (out.listError) {
    console.log(`!! 予約一覧を確認できませんでした（${out.listError}）。予約の有無を確かめられていません。予約照会・取消の画面で、手で確かめてください。`);
    code = 5;
  } else if (!out.listChecked) {
    console.log('申込を進めた枠が無いので、確認していません。');
  } else {
    console.log(`予約一覧（${out.listPages} ページを確認）:`);
    if (out.confirmedRows.length) {
      for (const row of out.confirmedRows) {
        console.log(`  確定した枠が載っています: ${row.date} ${row.start}-${row.end} ${row.facility} … ${row.status} ${row.fee} ${row.place}`);
        if (row.status === '承認待ち') console.log(`    （承認待ち＝仮予約。申込から ${provisionalDays} 営業日以内に支払う。口座振替の登録があれば不要）`);
      }
    }
    if (out.missing.length) {
      for (const w of out.missing) console.log(`!! 確定したのに、予約一覧に載っていません: ${slotLabel(w)}。画面で確かめてください。`);
      code = 6;
    }
    if (out.unexpected.length) {
      console.log(`!! 確定していない枠が、予約一覧に載っています。予約が入っている可能性があります（${out.unexpected.length} 件）。画面で確かめてください。`);
      for (const row of out.unexpected) console.log(`   ${row.date} ${row.start}-${row.end} ${row.facility} ${row.status} ${row.fee} ${row.place}`);
      code = 4;
    }
    if (!out.confirmedRows.length && !out.missing.length && !out.unexpected.length) {
      console.log('  選んだ枠は載っていません。この実行で入った予約はありません。');
    }
    for (const row of out.existing) {
      console.log(`  前からある予約（この実行の申込ではない）: ${row.date} ${row.start}-${row.end} ${row.facility} … ${row.status} ${row.fee} ${row.place}`);
    }
  }

  if (out.stopped) {
    console.log(`\n!! 途中で止まりました（${out.stopped.kind}）: ${out.stopped.message}`);
    code = out.stopped.kind === 'blocked' ? 2 : out.stopped.kind === 'uncertain' ? 7 : Math.max(code, 1);
  }
  console.error(`画面の記録: ${out.runDir}`);
  return code;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      headed: { type: 'boolean' },
      keep: { type: 'boolean' },
      login: { type: 'boolean' },
      guest: { type: 'boolean' },
      out: { type: 'string' },
      min: { type: 'string' },
      half: { type: 'boolean' },
      full: { type: 'boolean' },
      people: { type: 'string' },
      mirror: { type: 'boolean' },
      'manual-login': { type: 'boolean' },
      attendees: { type: 'string' },
      'max-total': { type: 'string' },
      submit: { type: 'boolean' },
      at: { type: 'string' },
      max: { type: 'string' },
      today: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, file] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return command ? 0 : 1;
  }
  if (command !== 'book' && (values.submit || values.at !== undefined || values.max !== undefined)) {
    console.error('--submit / --at / --max は、book のオプションです。');
    return 1;
  }
  const minCapacity = values.min !== undefined ? Number(values.min) : undefined;
  if (minCapacity !== undefined && (command !== 'suggest' || !Number.isInteger(minCapacity) || minCapacity < 1)) {
    console.error('--min は suggest のオプションです。1 以上の整数（定員の下限）で指定してください。');
    return 1;
  }
  if (command !== 'suggest' && (values.half || values.full || values.mirror || values.people !== undefined)) {
    console.error('--people / --half / --full / --mirror は、suggest のオプションです。');
    return 1;
  }
  const people = values.people !== undefined ? Number(values.people) : undefined;
  if (people !== undefined && (!Number.isInteger(people) || people < 1)) {
    console.error('--people は 1 以上の整数（使う人数）で指定してください。');
    return 1;
  }
  if ([people !== undefined, values.half, values.full].filter(Boolean).length > 1) {
    console.error('--people・--half・--full は、どれか 1 つだけを付けてください（--people は人数から半面か全面かを決めます）。');
    return 1;
  }
  if (command === 'login') {
    const site = loadSiteConfig();
    if (outsideRunWindow(site, Date.now(), 'いまの時刻')) return 1;
    await login(site, { keep: values.keep });
    return 0;
  }
  if (!['parse', 'check', 'book', 'suggest'].includes(command)) {
    console.error(`知らないコマンドです: ${command}\n${USAGE}`);
    return 1;
  }

  const cfg = loadFacilityConfig();
  const site = loadSiteConfig();
  const today = values.today ?? todayIn(site.timezone);
  const parsed = parseWishes(readInput(file), cfg, today, { suggest: command === 'suggest' });
  // 受けられない行があるときは、何も出さず・何も照会せずに止める
  if (reportParse(parsed)) return 1;

  if (command === 'parse') {
    console.log(JSON.stringify(parsed.wishes, null, 2));
    return 0;
  }
  if (!parsed.wishes.length) {
    console.error('照会する希望がありません。');
    return 1;
  }

  if (command === 'book') {
    const attendees = values.attendees !== undefined ? Number(values.attendees) : site.application.attendees;
    if (attendees === null || !Number.isInteger(attendees) || attendees < 1 || attendees > 99999) {
      console.error('入場者数が決まっていません。--attendees N（1〜99999 の整数）で指定するか、config/site.yaml の application.attendees に書いてください。');
      return 1;
    }
    const maxTotal = values['max-total'] !== undefined ? Number(values['max-total']) : undefined;
    if (maxTotal !== undefined && (!Number.isInteger(maxTotal) || maxTotal < 0)) {
      console.error('--max-total は 0 以上の整数（円）で指定してください。');
      return 1;
    }
    const max = values.max !== undefined ? Number(values.max) : undefined;
    if (max !== undefined && (!Number.isInteger(max) || max < 1)) {
      console.error('--max は 1 以上の整数（確定する枠の数の上限）で指定してください。');
      return 1;
    }
    const at = values.at !== undefined ? parseAtTime(values.at) : undefined;
    if (values.at !== undefined && !at) {
      console.error('--at は HH:MM の形（例: 09:00）で指定してください。');
      return 1;
    }
    if (at) {
      // --at: サイトにつなぐのは、開始の数分前のログインから。ログインの時刻と開始の時刻の両方が、動かしてよい時間に入ること
      const targetMs = epochInZone(today, at, site.timezone);
      if (targetMs <= Date.now()) {
        console.error(`指定時刻 ${at} は、すでに過ぎています（今日は ${today}）。`);
        return 1;
      }
      const leadMin = loginLeadMinutes(site);
      if (outsideRunWindow(site, targetMs - leadMin * 60_000, `--at ${at} のログインの時刻（${leadMin} 分前）`)) return 1;
      if (outsideRunWindow(site, targetMs, `--at ${at} の時刻`)) return 1;
    } else if (outsideRunWindow(site, Date.now(), 'いまの時刻')) {
      return 1;
    }
    const requests = new Set(parsed.wishes.map((w) => w.request)).size;
    const alternatives = parsed.wishes.some((w) => w.choice > 0) ? '（第 1 希望を選べなかったものだけ、第 2 希望を申込みます）' : '';
    console.error(`${requests} つの希望を、料金確認の画面まで進めます${alternatives}。${values.submit ? '--submit あり: 全項目が一致した申込だけ、確定ボタンを押します。' : '確定はしません。'}`);
    const out = await runBook(parsed.wishes, cfg, site, {
      today,
      headed: values.headed,
      auth: authFor(values['manual-login']),
      values: { ...site.application, attendees },
      maxTotal,
      submit: values.submit === true,
      max,
      at: at ?? undefined,
      log: (m) => console.error(`[${new Date().toLocaleTimeString('ja-JP', { hour12: false })}] ${m}`),
    });
    return printBook(out, site.rules.provisionalPaymentBusinessDays);
  }

  if (outsideRunWindow(site, Date.now(), 'いまの時刻')) return 1;

  if (command === 'suggest') {
    if (values.mirror && !cfg.facilities.some((f) => f.mirror === true)) {
      console.error('--mirror を付けましたが、config/facilities.yaml に鏡ありの施設（mirror: true）が 1 つもありません。鏡のある施設に mirror: true を書いてください。サイトにはつないでいません。');
      return 1;
    }
    const loggedIn = !values.guest;
    const rooms = new Set(parsed.wishes.map((w) => w.room)).size;
    console.error(`${rooms} 部屋を${loggedIn ? 'ログインして' : 'ゲストで'}照会します（1 画面に ${site.maxRoomsPerView} 部屋まで）。申込はしません。`);
    const out = await checkWishes(parsed.wishes, cfg, site, {
      today,
      headed: values.headed,
      auth: loggedIn ? authFor(values['manual-login']) : { kind: 'guest' },
    });
    const byPeople = people !== undefined ? filterForPeople(people, site.smallGroupMax) : {};
    const filter = { ...byPeople, ...(minCapacity !== undefined ? { minCapacity } : {}), ...(values.half ? { halfOnly: true } : {}), ...(values.full ? { full: true } : {}), mirrorOnly: values.mirror };
    if (people !== undefined) console.error(`${people} 名なので、${byPeople.full ? '全面（第１・第２の両方、またはもともと 1 部屋）' : '半面（鏡ありを先に並べる）'}で探します（少人数は ${site.smallGroupMax} 名まで）。`);
    // 鏡ありを先に並べる（画面も、book 用のファイルの行も）
    const rows = withMirrorLabels(mirrorFirst(filterSuggestRows(out.tableRows, parsed.wishes, parsed.openLines, cfg, filter), cfg), cfg);
    const list = summarize(rows);
    console.log(values.json ? JSON.stringify(list, null, 2) : formatSuggestions(list, loggedIn));
    if (!loggedIn) console.error('\n注意: ゲストの「空いて見える」は、いまウェブで申込めるとは限りません。');
    // 取れそうな枠を、book に渡せるファイルにする（行は全部「#」で止めてある）
    const wishPath = values.out ?? path.join('wishes', `suggest-${timestamp()}.txt`);
    fs.mkdirSync(path.dirname(path.resolve(wishPath)), { recursive: true });
    const checkedAt = new Date().toLocaleString('ja-JP', { timeZone: site.timezone, hour12: false });
    fs.writeFileSync(wishPath, wishFileOf(rows, cfg, { checkedAt, loggedIn, path: wishPath.replaceAll('\\', '/') }));
    console.error(`\nbook 用のファイル: ${wishPath}（申込みたい行の先頭の「# 」を消して、book に渡す）`);
    if (out.unknownAlts.length) {
      console.error(`\n知らない alt が出ました。docs/site-notes.md に足してください: ${out.unknownAlts.map((a) => `「${a}」`).join('、')}`);
    }
    console.error(`画面の記録: ${out.runDir}`);
    return 0;
  }

  const out = await checkWishes(parsed.wishes, cfg, site, {
    today,
    headed: values.headed,
    auth: values.login ? authFor(values['manual-login']) : { kind: 'guest' },
  });
  if (values.json) {
    console.log(JSON.stringify(out.results, null, 2));
  } else {
    console.log(
      formatTable(
        ['日付', '時間帯', '施設', '結果'],
        out.results.map((r) => [`${r.date}(${weekdayOf(r.date)})`, `${r.slot} ${r.start}-${r.end}`, r.facility, r.status]),
      ),
    );
  }
  if (values.login) {
    console.error('\nログイン後の画面で読みました。「空き」＝いまウェブで申込める。「申込対象外」＝空いているが、ウェブからは申込めない。');
  } else if (out.results.some((r) => r.status === '空き')) {
    console.error('\n注意: ゲストの「空き」は、いまウェブで申込めるとは限りません（ログインすると「申込対象外」になることがあります）。--login で確かめてください。');
  }
  if (out.unknownAlts.length) {
    console.error(`\n知らない alt が出ました。docs/site-notes.md に足してください: ${out.unknownAlts.map((a) => `「${a}」`).join('、')}`);
  }
  console.error(`画面の記録: ${out.runDir}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    if (e instanceof BlockedError) console.error(e.message);
    else if (e instanceof LoginError) console.error(e.message);
    else console.error(`エラー: ${(e as Error).message}`);
    process.exit(e instanceof BlockedError ? 2 : e instanceof LoginError ? 3 : 1);
  },
);
