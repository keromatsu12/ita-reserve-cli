import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planApplications, requestOutcomes } from '../src/book.ts';
import { interpretCalendar, positionOf } from '../src/calendar.ts';
import { type ExpectedConfirm, EXTRACT_CONFIRM_JS, type RawConfirm, compareConfirm, parseYen } from '../src/confirm.ts';
import { loadFacilityConfig, loadSiteConfig } from '../src/config.ts';
import { loadCredentials } from '../src/credentials.ts';
import { ApplyInputPage } from '../src/pages/ApplyInputPage.ts';
import { CalendarPage } from '../src/pages/CalendarPage.ts';
import { parseWishes } from '../src/parse.ts';
import { EXTRACT_RESERVATION_ROWS_JS, matchesSlot, parseReservationRow } from '../src/reservations.ts';
import { Session } from '../src/site/session.ts';

const cfg = loadFacilityConfig();
const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = (name: string) => fs.readFileSync(path.join(root, 'tests/fixtures', name), 'utf8');

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

/** 保存した画面の HTML を、サイトの script と外部の読み込みを外して開く。stubs は、サイトの JS の代わりに動かすもの。 */
async function open(html: string, stubs?: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.route('**/*', (route) => route.abort());
  await page.setContent(html.replace(/<script[\s\S]*?<\/script>/gi, ''), { waitUntil: 'domcontentloaded' });
  if (stubs) await page.evaluate(stubs); // setContent は新しい文書を作らないので、addInitScript は効かない
  return page;
}

function session(page: Page): Session {
  const site = { ...loadSiteConfig(), pauseMs: [0, 0] as [number, number] };
  return new Session(page, site, fs.mkdtempSync(path.join(os.tmpdir(), 'ita-test-')), 'T-');
}

describe('planApplications（部屋 × 月ごとに 1 回の申込）', () => {
  const parse = (text: string) => parseWishes(text, cfg, '2026-11-30').wishes;

  it('同じ部屋・同じ月は 1 回にまとめる', () => {
    const plans = planApplications(parse('2/6(土)18:00-21:30 @富士見地域センターレク\n2/20(土)9:00-12:00 @富士見地域センターレク'), cfg, '2026-11-30');
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ room: '富士見地域センターレクホール', start: '2027-02-01' });
    expect(plans[0].wishes).toHaveLength(2);
  });

  it('部屋が違えば別の申込、月が違えば別の申込（表示を変えると選択がリセットされるため）', () => {
    const plans = planApplications(
      parse('2/6(土)18:00-21:30 @富士見地域センターレク\n2/6(土)18:00-21:30 @仲宿地域センターレク\n3/6(土)18:00-21:30 @富士見地域センターレク'),
      cfg,
      '2026-11-30',
    );
    expect(plans.map((p) => `${p.start} ${p.room}`)).toEqual([
      '2027-02-01 仲宿地域センターレクホール',
      '2027-02-01 富士見地域センターレクホール',
      '2027-03-01 富士見地域センターレクホール',
    ]);
  });

  it('今月の希望は、表示開始日が今日になる', () => {
    expect(planApplications(parse('12/22(火)9:00-12:00 @富士見地域センターレク'), cfg, '2026-12-05')[0].start).toBe('2026-12-05');
  });

  it('同じ枠が 2 行あっても 1 回だけ', () => {
    const plans = planApplications(parse('2/6(土)18:00-21:30 @富士見地域センターレク\n2/6(土)18:00-21:30 @富士見地域センターレク'), cfg, '2026-11-30');
    expect(plans[0].wishes).toHaveLength(1);
  });
});

describe('compareConfirm', () => {
  const slots = [
    { room: '富士見地域センターレクホール', date: '2026-12-08', start: '13:00', end: '17:00' },
    { room: '富士見地域センターレクホール', date: '2026-12-22', start: '09:00', end: '12:00' },
  ];
  const fields = { purpose: 'ダンス', content: '', genre: '', attendees: 1 };
  const raw = (): RawConfirm => ({
    rows: [
      { facility: '富士見地域センターレクホール（１２０名）', date: '12月8日', time: '13:00 ～ 17:00', fee: '3,500円', extra: '0円' },
      { facility: '富士見地域センターレクホール（１２０名）', date: '12月22日', time: '09:00 ～ 12:00', fee: '2,700円', extra: '0円' },
    ],
    total: { fee: '6,200円', extra: '0円' },
    fields: { 行事名称: 'ダンス', 行事内容: '', ジャンル: 'ダンス・バレエ等', 入場者数: '1', 支払方法: '口座' },
  });
  const expected = (over: Partial<ExpectedConfirm> = {}): ExpectedConfirm => ({ slots, fields, ...over });
  const failed = (r: ReturnType<typeof compareConfirm>) => r.checks.filter((c) => !c.ok).map((c) => c.item);

  it('全部一致すれば ok', () => {
    const r = compareConfirm(raw(), expected());
    expect(failed(r)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('日付が違えば不一致（月日で比べる）', () => {
    const a = raw();
    a.rows[0].date = '12月9日';
    const r = compareConfirm(a, expected());
    expect(r.ok).toBe(false);
    expect(failed(r)).toEqual(['枠', '枠']); // 希望の枠が画面に無い／画面に希望にない行がある
  });

  it('時間帯が違えば不一致', () => {
    const a = raw();
    a.rows[1].time = '13:00 ～ 17:00';
    expect(compareConfirm(a, expected()).ok).toBe(false);
  });

  it('部屋が違えば不一致', () => {
    const a = raw();
    a.rows[0].facility = '清水地域センターレクホール（１６０名）';
    expect(compareConfirm(a, expected()).ok).toBe(false);
  });

  it('画面に希望にない行があれば不一致', () => {
    const a = raw();
    a.rows.push({ facility: '富士見地域センターレクホール（１２０名）', date: '12月23日', time: '09:00 ～ 12:00', fee: '2,700円', extra: '0円' });
    a.total = { fee: '8,900円', extra: '0円' };
    const r = compareConfirm(a, expected());
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => !c.ok)?.expected).toBe('（希望にない）');
  });

  it('付帯・照明料金が 0 円でなければ不一致', () => {
    const a = raw();
    a.rows[0].extra = '500円';
    a.total = { fee: '6,200円', extra: '500円' };
    expect(failed(compareConfirm(a, expected()))).toContain('付帯・照明料金');
  });

  it('合計が行の合計と合わなければ不一致', () => {
    const a = raw();
    a.total = { fee: '6,300円', extra: '0円' };
    expect(failed(compareConfirm(a, expected()))).toContain('合計（施設料金）');
  });

  it('金額が円で読めなければ不一致', () => {
    const a = raw();
    a.rows[0].fee = '未定';
    expect(compareConfirm(a, expected()).ok).toBe(false);
  });

  it('合計金額の上限（maxTotal）を超えれば不一致、以内なら一致', () => {
    expect(failed(compareConfirm(raw(), expected({ maxTotal: 6000 })))).toEqual(['合計金額の上限']);
    expect(compareConfirm(raw(), expected({ maxTotal: 6200 })).ok).toBe(true);
  });

  it('申込内容が入れた値と違えば不一致', () => {
    const a = raw();
    a.fields['入場者数'] = '5';
    a.fields['行事名称'] = 'その他';
    expect(failed(compareConfirm(a, expected()))).toEqual(['行事名称', '入場者数']);
  });

  it('表が読めなければ不一致', () => {
    expect(compareConfirm(null, expected()).ok).toBe(false);
  });

  it('parseYen', () => {
    expect(parseYen('3,500円')).toBe(3500);
    expect(parseYen('０円')).toBe(0);
    expect(parseYen('未定')).toBeNull();
  });
});

describe('料金確認の画面（fixture）の読み取り', () => {
  it('表の行・合計・申込内容を読み、希望と突き合わせて一致する', async () => {
    const page = await open(fixture('confirm-page.html'));
    const raw = (await page.evaluate(EXTRACT_CONFIRM_JS)) as RawConfirm;
    expect(raw.rows).toEqual([
      { facility: '富士見地域センターレクホール（１２０名）', date: '12月8日', time: '13:00 ～ 17:00', fee: '3,500円', extra: '0円' },
      // rowspan で結合されていた施設名が、2 行目にも展開される
      { facility: '富士見地域センターレクホール（１２０名）', date: '12月22日', time: '09:00 ～ 12:00', fee: '2,700円', extra: '0円' },
    ]);
    expect(raw.total).toEqual({ fee: '6,200円', extra: '0円' });
    expect(raw.fields).toMatchObject({ 行事名称: 'ダンス', 行事内容: '', ジャンル: 'ダンス・バレエ等', 入場者数: '1', 支払方法: '口座' });
    expect(raw.buttons).toEqual({ confirm: true, futai: true, terms: true });

    const r = compareConfirm(raw, {
      slots: [
        { room: '富士見地域センターレクホール', date: '2026-12-08', start: '13:00', end: '17:00' },
        { room: '富士見地域センターレクホール', date: '2026-12-22', start: '09:00', end: '12:00' },
      ],
      fields: { purpose: 'ダンス', content: '', genre: '', attendees: 1 },
    });
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
  });

  it('同じ日に複数の区分を選ぶと日付の欄が結合される。展開して行ごとに読む', async () => {
    const html = `<table summary="予約対象施設、時間帯、料金を確認するための表。"><tbody>
      <tr><th scope="col">施設名</th><th scope="col">日付</th><th scope="col">区分</th><th scope="col">施設料金</th><th scope="col">付帯</th></tr>
      <tr><td rowspan="3">甲ホール（１００名）</td><td rowspan="2">12月25日</td><td>09:00 ～ 12:00</td><td>1,000円</td><td>0円</td></tr>
      <tr><td>13:00 ～ 17:00</td><td>2,000円</td><td>0円</td></tr>
      <tr><td rowspan="1">12月26日</td><td>18:00 ～ 21:30</td><td>3,000円</td><td>0円</td></tr>
      <tr><th colspan="3">合計金額（税込み）</th><td>6,000円</td><td>0円</td></tr></tbody></table>`;
    const raw = (await (await open(html)).evaluate(EXTRACT_CONFIRM_JS)) as RawConfirm;
    expect(raw.rows.map((r) => [r.facility, r.date, r.time, r.fee])).toEqual([
      ['甲ホール（１００名）', '12月25日', '09:00 ～ 12:00', '1,000円'],
      ['甲ホール（１００名）', '12月25日', '13:00 ～ 17:00', '2,000円'],
      ['甲ホール（１００名）', '12月26日', '18:00 ～ 21:30', '3,000円'],
    ]);
    expect(raw.total).toEqual({ fee: '6,000円', extra: '0円' });
  });

});

describe('申込入力の画面（fixture）', () => {
  // 第１・第２に分かれる施設の申込入力にだけある「音の調整」の欄（2026-12-06 の画面の形）
  const addSound = (page: Page) =>
    page.evaluate(`(() => {
      const s = document.createElement('select');
      s.name = 'cmbOtomore'; s.id = 'cmbOtomore';
      for (const t of ['選択してください', '１．音出さない・隣で音可', '２．音出さない・隣で音不可', '３．大きな音を出す']) { const o = document.createElement('option'); o.textContent = t; o.value = t; s.appendChild(o); }
      document.body.appendChild(s);
    })()`);
  const soundOf = (page: Page) => page.evaluate(`document.querySelector('select[name=cmbOtomore]').selectedOptions[0].textContent`);

  it('音の調整の欄があれば、設定の文字に合う選択肢を選ぶ', async () => {
    const page = await open(fixture('apply-input-page.html'));
    await addSound(page);
    await new ApplyInputPage(session(page)).fill({ purpose: 'ダンス', content: '', genre: '', attendees: 12, sound: '大きな音を出す' });
    expect(await soundOf(page)).toBe('３．大きな音を出す');
  });

  it('音の調整が決まっていなければ、推測で選ばずに止まる（やり直さない）', async () => {
    const page = await open(fixture('apply-input-page.html'));
    await addSound(page);
    await expect(new ApplyInputPage(session(page)).fill({ purpose: 'ダンス', content: '', genre: '', attendees: 12, sound: '' })).rejects.toThrow('application.sound');
  });

  it('音の調整の文字が 2 つ以上に合えば止まる', async () => {
    const page = await open(fixture('apply-input-page.html'));
    await addSound(page);
    await expect(new ApplyInputPage(session(page)).fill({ purpose: 'ダンス', content: '', genre: '', attendees: 12, sound: '音出さない' })).rejects.toThrow('2 件');
  });

  it('行事名称・入場者数・行事内容・ジャンルを入れる', async () => {
    const page = await open(fixture('apply-input-page.html'));
    await new ApplyInputPage(session(page)).fill({ purpose: 'ダンス', content: 'テスト', genre: '', attendees: 12, sound: '' });
    const v = await page.evaluate(`({
      purpose: document.querySelector('select[name=cmbRiyoMokuteki]').selectedOptions[0].textContent.trim(),
      count: document.querySelector('input[name=txtNyujoCount]').value,
      content: document.querySelector('input[name=txtGyojiNaiyo]').value,
      genre: document.querySelector('select[name=cmbGenreSmall]').selectedOptions[0].textContent.trim(),
    })`);
    expect(v).toEqual({ purpose: 'ダンス', count: '12', content: 'テスト', genre: 'ダンス・バレエ等' });
  });
});

describe('ログイン後のカレンダー（fixture）のマス選択', () => {
  // サイトの JS（chng_CalImageX）は、押したマスの alt を「選択しています」に変えるだけ。その動きだけを代わりに置く
  const stub = `window.chng_CalImageX = function (i) { var e = document.getElementById('i_record' + i); e.alt = '選択しています'; e.title = e.alt; };`;

  it('申込める「空」のマスを位置で見つけて押し、選択しています を数える', async () => {
    const page = await open(fixture('calendar-login-2026-12.html'), stub);
    const cal = new CalendarPage(session(page), true);
    const raw = await cal.readRaw();
    const calendar = interpretCalendar(raw, '2026-12-01');

    const pos = positionOf(calendar, '富士見地域センターレクホール', '2026-12-22', '09:00', '12:00')!;
    expect(raw.facilities[pos.facility].slots[pos.slot].cells[pos.col]).toBe('空いています');
    expect(await cal.select(pos)).toBe(true);
    // 押したのは 12/22 09:00 のマス（onclick の引数に日付と時刻が入っている）
    expect(await page.locator('[data-ita-target]').getAttribute('onclick')).toContain('20261222_900');

    const pos2 = positionOf(calendar, '富士見地域センターレクホール', '2026-12-08', '13:00', '17:00')!;
    expect(await cal.select(pos2)).toBe(true);
    expect(await page.locator('[data-ita-target]').getAttribute('onclick')).toContain('20261208_1300');
    expect(await cal.selectedCount()).toBe(2);
  });

  it('申込めないマス（予約済み・対象外）は、押せるマスとして見つからない', async () => {
    const page = await open(fixture('calendar-login-2026-12.html'), stub);
    const cal = new CalendarPage(session(page), true);
    const raw = await cal.readRaw();
    const calendar = interpretCalendar(raw, '2026-12-01');
    // 12/1 09:00 は、ログインでは「申込対象外」。押せる input ではない
    const pos = positionOf(calendar, '富士見地域センターレクホール', '2026-12-01', '09:00', '12:00')!;
    expect(raw.facilities[pos.facility].slots[pos.slot].cells[pos.col]).toBe('空いていますがウェブサイトからの予約申込対象外です');
    expect(await cal.select(pos)).toBe(false);
    expect(await cal.selectedCount()).toBe(0);
  });
});

describe('予約一覧の行の読み取り', () => {
  it('行の文字から、日付・時間・施設・状態・料金・受付場所を取る', () => {
    const row = parseReservationRow('2026年12月8日（火） 18:00 ～ 21:30 地域センター 富士見地域センターレクホール（１２０名） ダンス パーティ・懇親会 未入金 3,100円 WEB');
    expect(row).toEqual({
      date: '2026-12-08',
      start: '18:00',
      end: '21:30',
      facility: '地域センター 富士見地域センターレクホール(120名) ダンス パーティ・懇親会', // NFKC で全角の数字・括弧は半角になる
      status: '未入金',
      place: 'WEB',
      fee: '3,100円',
    });
  });

  it('承認待ち（仮予約）・窓口も読める', () => {
    const row = parseReservationRow('2026年12月6日（日） 09:00 ～ 12:00 地域センター きたのホール第２レクホール（１２０名） ダンス ダンス・バレエ等 承認待ち 2,800円 WEB');
    expect(row).toMatchObject({ status: '承認待ち', place: 'WEB', fee: '2,800円' });
    expect(parseReservationRow('2026年12月6日（日） 18:00 ～ 21:30 地域センター 下赤塚地域センター第１レク（１１０名） ダンス 未入金 3,100円 窓口')?.place).toBe('窓口');
  });

  it('枠として読めない文字は null', () => {
    expect(parseReservationRow('次のページ')).toBeNull();
  });

  it('希望の枠（部屋・日付・時間帯）と一致するかを見る。時間帯が違えば別の予約', () => {
    const row = parseReservationRow('2026年12月8日（火） 18:00 ～ 21:30 地域センター 富士見地域センターレクホール（１２０名） ダンス 未入金 3,100円 WEB')!;
    expect(matchesSlot(row, { room: '富士見地域センターレクホール', date: '2026-12-08', start: '18:00', end: '21:30' })).toBe(true);
    expect(matchesSlot(row, { room: '富士見地域センターレクホール', date: '2026-12-08', start: '13:00', end: '17:00' })).toBe(false);
    expect(matchesSlot(row, { room: '清水地域センターレクホール', date: '2026-12-08', start: '18:00', end: '21:30' })).toBe(false);
  });

  it('画面の行（tr onclick）の見える文字だけを読む（script の中の文字は含めない）', async () => {
    const html = `<table><tr onclick="oneClickSubmit('txtApplyUniqKey','Enter','X');"><td>2026年12月8日 <script>var x = 'setWeekImage(1)';</script>（火）<br>13:00 ～ 17:00</td><td>地域センター<br>富士見地域センターレクホール（１２０名）</td><td>未入金<br>3,500円</td><td>WEB</td></tr></table>`;
    const page = await (await browser.newContext()).newPage();
    await page.setContent(html);
    const texts = (await page.evaluate(EXTRACT_RESERVATION_ROWS_JS)) as string[];
    expect(texts).toHaveLength(1);
    expect(texts[0]).not.toContain('setWeekImage');
    expect(parseReservationRow(texts[0])).toMatchObject({ date: '2026-12-08', start: '13:00', status: '未入金', place: 'WEB' });
  });
});

describe('認証情報', () => {
  it('.env が無ければ null（手でのログインにする）', () => {
    expect(loadCredentials(path.join(os.tmpdir(), 'ita-test-no-such-env'))).toBeNull();
  });

  it('値が足りなければ null。読めれば値を返す（値は表示しない）。# や空白を含む値は、引用符で囲めば読める', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ita-test-'));
    fs.writeFileSync(path.join(dir, 'a.env'), 'ITA_USER_ID=u1\n');
    expect(loadCredentials(path.join(dir, 'a.env'))).toBeNull();
    fs.writeFileSync(path.join(dir, 'b.env'), 'ITA_USER_ID=u1\nITA_PASSWORD="p w#1"\n');
    expect(loadCredentials(path.join(dir, 'b.env'))).toEqual({ userId: 'u1', password: 'p w#1' });
  });
});

describe('planApplications（第１・第２に分かれる施設）', () => {
  it('板橋第1・第2 は別々の申込にし、部屋選択ではどちらも「半面」を選ぶ。表の部屋名は第１・第２', () => {
    const cfg = loadFacilityConfig();
    const r = parseWishes('2/20(土)18:00-21:30 @板橋第1\n2/20(土)18:00-21:30 @板橋第2', cfg, '2026-12-06');
    expect(r.errors).toEqual([]);
    const plans = planApplications(r.wishes, cfg, '2026-12-06');
    expect(plans.map((p) => [p.room, p.selectRoom])).toEqual([
      ['板橋地域センター第１レクホール', '板橋地域センターレクリエーションホール半面'],
      ['板橋地域センター第２レクホール', '板橋地域センターレクリエーションホール半面'],
    ]);
  });

  it('「+」で一緒に取る第１・第２は、1 回の申込（部屋選択の「半面」× 月）にまとめる', () => {
    const cfg = loadFacilityConfig();
    const r = parseWishes('2/20(土)夜 @板橋第1 + 板橋第2', cfg, '2026-12-06');
    expect(r.errors).toEqual([]);
    const plans = planApplications(r.wishes, cfg, '2026-12-06');
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ room: '板橋地域センター第１レクホール + 板橋地域センター第２レクホール', selectRoom: '板橋地域センターレクリエーションホール半面' });
    expect(plans[0].wishes.map((w) => w.room)).toEqual(['板橋地域センター第１レクホール', '板橋地域センター第２レクホール']);
  });
});

describe('requestOutcomes（希望ごとの結果）', () => {
  const cfg = loadFacilityConfig();
  const r = parseWishes('2/20(土)夜 @板橋第1 + 板橋第2 / 志村第2\n2/21(日)午後 @志村第2', cfg, '2026-12-06');
  const plan = (choice: number, line = 1) => ({ type: '', place: '', room: '', selectRoom: '', start: '', wishes: r.wishes.filter((w) => w.choice === choice && w.sourceLine === line) });

  it('取れた第何希望・試した数・希望の並びを出す', () => {
    const won = new Map([[r.wishes[2].request, 1]]);
    const results = [
      { plan: plan(0), selected: [], skipped: [] },
      { plan: plan(1), selected: [r.wishes[2]], skipped: [] },
      { plan: plan(0, 2), selected: [], skipped: [] },
    ];
    expect(requestOutcomes(r.wishes, won, results)).toEqual([
      { request: '1|夜間', label: '2027-02-20 夜間 18:00-21:30', sourceLine: 1, choices: ['板橋地域センター第1レク + 板橋地域センター第2レク', '志村コミュニティホール第2レク'], chosen: 1, tried: 2 },
      { request: '2|午後', label: '2027-02-21 午後 13:00-17:00', sourceLine: 2, choices: ['志村コミュニティホール第2レク'], chosen: null, tried: 1 },
    ]);
  });
});
