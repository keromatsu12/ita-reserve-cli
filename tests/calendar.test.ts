import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXTRACT_CALENDAR_JS, type RawCalendar, capacityOf, interpretCalendar, lookup, roomNameOf, statusOf } from '../src/calendar.ts';
import { tableRowsOf } from '../src/check.ts';

describe('statusOf', () => {
  it('知っている alt を結果にする', () => {
    expect(statusOf('空いています')).toBe('空き');
    expect(statusOf('予約済みです')).toBe('予約済み');
  });
  it('知らない alt は推測せず「不明(alt)」にする', () => {
    expect(statusOf('施設を利用できません')).toBe('不明(施設を利用できません)');
    expect(statusOf('休館日です')).toBe('不明(休館日です)');
    expect(statusOf('抽選中です')).toBe('不明(抽選中です)');
    expect(statusOf('空いていますがウェブサイトからの予約申込対象外です')).toBe('申込対象外');
    expect(statusOf(null)).toBe('不明(altなし)');
  });
});

describe('roomNameOf', () => {
  it('全角の定員の表記を除く', () => {
    expect(roomNameOf('富士見地域センターレクホール（１２０名）')).toBe('富士見地域センターレクホール');
    expect(roomNameOf('仲宿地域センターレクホール')).toBe('仲宿地域センターレクホール');
  });
  it('括弧の無い定員の表記（「 １７０名」）も除く', () => {
    expect(roomNameOf('仲町地域センター第１レクホール １７０名')).toBe('仲町地域センター第1レクホール');
  });
});

describe('capacityOf', () => {
  it('2 通りの書き方から定員を読む。書いていなければ null', () => {
    expect(capacityOf('富士見地域センターレクホール（１２０名）')).toBe(120);
    expect(capacityOf('仲町地域センター第１レクホール １７０名')).toBe(170);
    expect(capacityOf('仲宿地域センターレクホール')).toBeNull();
  });
});

const raw: RawCalendar = {
  days: [
    { month: 12, day: 30, label: '木曜日' },
    { month: 12, day: 31, label: '金曜日' },
    { month: 1, day: 1, label: '祝日' },
  ],
  facilities: [
    {
      name: '富士見地域センターレクホール（１２０名）',
      slots: [
        { time: '09:00 ～12:00', cells: ['空いています', '予約済みです', '休館日です'] },
        { time: '18:00 ～21:30', cells: ['予約済みです', null, '空いています'] },
      ],
    },
  ],
};

describe('interpretCalendar', () => {
  const cal = interpretCalendar(raw, '2026-12-30');

  it('年をまたぐ見出しは、月が戻ったら翌年にする', () => {
    expect(cal.from).toBe('2026-12-30');
    expect(cal.to).toBe('2027-01-01');
    expect(lookup(cal, '富士見地域センターレクホール', '2027-01-01', '18:00', '21:30')).toBe('空き');
  });

  it('部屋・日付・時間帯でマスを引く', () => {
    const room = '富士見地域センターレクホール';
    expect(lookup(cal, room, '2026-12-30', '09:00', '12:00')).toBe('空き');
    expect(lookup(cal, room, '2026-12-31', '09:00', '12:00')).toBe('予約済み');
    expect(lookup(cal, room, '2027-01-01', '09:00', '12:00')).toBe('不明(休館日です)');
    expect(lookup(cal, room, '2026-12-31', '18:00', '21:30')).toBe('不明(altなし)');
  });

  it('tableRowsOf: 表の全部の部屋について、希望の日付・時間帯（表の範囲内）を出す。部屋名には定員を付ける', () => {
    const wish = (date: string, start: string, end: string) => ({ date, slot: 's', start, end, facility: 'x', room: 'どこでも', sourceLine: 1, request: '1|s', choice: 0 });
    const rows = tableRowsOf(cal, [wish('2026-12-30', '09:00', '12:00'), wish('2026-12-30', '09:00', '12:00'), wish('2027-03-01', '09:00', '12:00')]);
    expect(rows).toEqual([
      { date: '2026-12-30', slot: 's', start: '09:00', end: '12:00', facility: '富士見地域センターレクホール(120名)', room: '富士見地域センターレクホール', sourceLine: 1, request: '1|s', choice: 0, status: '空き', capacity: 120 },
    ]);
  });

  it('表に無い部屋・日付・時間帯は「不明(表に無い)」', () => {
    expect(lookup(cal, '清水地域センターレクホール', '2026-12-30', '09:00', '12:00')).toBe('不明(表に無い)');
    expect(lookup(cal, '富士見地域センターレクホール', '2027-02-01', '09:00', '12:00')).toBe('不明(表に無い)');
    expect(lookup(cal, '富士見地域センターレクホール', '2026-12-30', '13:00', '17:00')).toBe('不明(表に無い)');
  });

  it('表示開始日と最初の列が違えば止める', () => {
    expect(() => interpretCalendar(raw, '2026-12-29')).toThrow('最初の日');
  });

  it('マスの数が日付の列と合わなければ止める', () => {
    const bad: RawCalendar = { ...raw, facilities: [{ name: '甲', slots: [{ time: '09:00 ～12:00', cells: ['空いています'] }] }] };
    expect(() => interpretCalendar(bad, '2026-12-30')).toThrow('マスが 1 個');
  });
});

// 調査で保存した実際の画面（2027-02-01 から 31 日表示）。ブラウザ内の読み取りを確かめる
describe('実際の画面（fixture）の読み取り', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it('3 館・31 日・3 区分を読み、2/6 の仲宿の夜間などを引ける', async () => {
    const html = fs.readFileSync(fileURLToPath(new URL('./fixtures/calendar-2027-02.html', import.meta.url)), 'utf8');
    // サイトの script と外部の読み込みを外し、HTML の構造だけを読む（読み取りの JS は evaluate で動かす）
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route('**/*', (route) => route.abort());
    await page.setContent(html.replace(/<script[\s\S]*?<\/script>/gi, ''), { waitUntil: 'domcontentloaded' });
    const data = (await page.evaluate(EXTRACT_CALENDAR_JS)) as RawCalendar;
    await context.close();

    expect(data.days).toHaveLength(31);
    expect(data.facilities.map((f) => roomNameOf(f.name))).toEqual([
      '仲宿地域センターレクホール',
      '富士見地域センターレクホール',
      '清水地域センターレクホール',
    ]);
    for (const f of data.facilities) {
      expect(f.slots.map((s) => s.time.replace(/\s/g, ''))).toEqual(['09:00～12:00', '13:00～17:00', '18:00～21:30']);
      for (const s of f.slots) expect(s.cells).toHaveLength(31);
    }

    const cal = interpretCalendar(data, '2027-02-01');
    expect(cal.to).toBe('2027-03-03');
    // 調査したときの画面: 3/1〜3/3 は「施設を利用できません」、祝日は 2/11・2/23
    expect(lookup(cal, '仲宿地域センターレクホール', '2027-03-01', '09:00', '12:00')).toBe('不明(施設を利用できません)');
    expect(data.days.filter((d) => d.label.includes('祝日')).map((d) => `${d.month}/${d.day}`)).toEqual(['2/11', '2/23']);
    // 2/7（日）仲宿の午前は空き、2/1（月）は予約済み
    expect(lookup(cal, '仲宿地域センターレクホール', '2027-02-07', '09:00', '12:00')).toBe('空き');
    expect(lookup(cal, '仲宿地域センターレクホール', '2027-02-01', '09:00', '12:00')).toBe('予約済み');
  });
});

// ログイン後の画面では、申込める「空」のマスが <img> ではなく <input type="image"> になる（段 C の調査）
describe('ログイン後の画面のマス（input type=image）', () => {
  it('img のマスと input のマスの両方から alt を読む', async () => {
    const html = `<table><tr><th><p class="day">12月<br>1日<br><img alt="火曜日"></p></th><th><p class="day">12月<br>2日<br><img alt="水曜日"></p></th></tr>
      <tr><td class="facmds">富士見地域センターレクホール（１２０名）</td></tr>
      <tr><td class="facmdstime">09:00 ～12:00</td>
        <td><input type="image" alt="空いています"></td>
        <td><img alt="空いていますがウェブサイトからの予約申込対象外です"></td></tr></table>`;
    const browser = await chromium.launch();
    try {
      const page = await (await browser.newContext()).newPage();
      await page.setContent(html);
      const data = (await page.evaluate(EXTRACT_CALENDAR_JS)) as RawCalendar;
      expect(data.facilities[0].slots[0].cells).toEqual(['空いています', '空いていますがウェブサイトからの予約申込対象外です']);
      const cal = interpretCalendar(data, '2026-12-01');
      expect(lookup(cal, '富士見地域センターレクホール', '2026-12-01', '09:00', '12:00')).toBe('空き');
      // ログイン後の画面にだけ出る「予約申込対象外」は、申込めない空きとして分けて出す
      expect(lookup(cal, '富士見地域センターレクホール', '2026-12-02', '09:00', '12:00')).toBe('申込対象外');
    } finally {
      await browser.close();
    }
  });
});
