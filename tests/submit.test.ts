import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Carry, decideSlots } from '../src/book.ts';
import { ALT_WEB_NOT_ALLOWED, type RawCalendar, interpretCalendar } from '../src/calendar.ts';
import { ConfirmPage } from '../src/pages/ConfirmPage.ts';
import type { Wish } from '../src/parse.ts';
import { Session } from '../src/site/session.ts';
import { loadSiteConfig } from '../src/config.ts';
import { clockString, epochInZone, median, parseAtTime, sleepUntil } from '../src/util.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

const ROOM = '富士見地域センターレクホール';
const wish = (date: string, start: string, end: string): Wish => ({ date, slot: 's', start, end, facility: '富士見地域センターレク', room: ROOM, sourceLine: 1, request: `${date}|${start}`, choice: 0 });

// 12/1〜12/5 の 5 日、午前・午後の 2 区分
const raw: RawCalendar = {
  days: [1, 2, 3, 4, 5].map((day) => ({ month: 12, day, label: '' })),
  facilities: [
    {
      name: `${ROOM}（１２０名）`,
      slots: [
        { time: '09:00 ～12:00', cells: ['空いています', '予約済みです', '空いています', ALT_WEB_NOT_ALLOWED, '空いています'] },
        { time: '13:00 ～17:00', cells: ['空いています', '空いています', '空いています', '空いています', '予約済みです'] },
      ],
    },
  ],
};
const calendar = interpretCalendar(raw, '2026-12-01');
const carry = (remaining: number): Carry => ({ remaining, unavailable: new Set() });
const skips = (ds: ReturnType<typeof decideSlots>) => ds.map((d) => ('skip' in d ? d.skip : '選ぶ'));

describe('decideSlots（どの枠を選ぶか）', () => {
  const wishes = [wish('2026-12-01', '09:00', '12:00'), wish('2026-12-03', '09:00', '12:00'), wish('2026-12-01', '13:00', '17:00')];

  it('申込める「空」だけを選ぶ', () => {
    expect(skips(decideSlots(wishes, calendar, raw, carry(99)))).toEqual(['選ぶ', '選ぶ', '選ぶ']);
  });

  it('--max の残りを超える枠は選ばない（先に書いた希望から選ぶ）', () => {
    const c = carry(2);
    expect(skips(decideSlots(wishes, calendar, raw, c))).toEqual(['選ぶ', '選ぶ', '--max の上限']);
    expect(skips(decideSlots(wishes, calendar, raw, carry(1)))).toEqual(['選ぶ', '--max の上限', '--max の上限']);
    expect(skips(decideSlots(wishes, calendar, raw, carry(0)))).toEqual(['--max の上限', '--max の上限', '--max の上限']);
  });

  it('埋まっていた枠・申込対象外の枠・表に無い枠は飛ばし、上限の枠数に数えない', () => {
    const mixed = [
      wish('2026-12-02', '09:00', '12:00'), // 予約済み
      wish('2026-12-04', '09:00', '12:00'), // 申込対象外
      wish('2026-12-09', '09:00', '12:00'), // 表に無い日
      wish('2026-12-01', '09:00', '12:00'), // 空き
    ];
    expect(skips(decideSlots(mixed, calendar, raw, carry(1)))).toEqual(['予約済み', '申込対象外', '不明(表に無い)', '選ぶ']);
  });

  it('埋まっていた枠は、やり直しのときに取り直さない', () => {
    const c = carry(99);
    const w = [wish('2026-12-02', '09:00', '12:00'), wish('2026-12-01', '09:00', '12:00')];
    expect(skips(decideSlots(w, calendar, raw, c))).toEqual(['予約済み', '選ぶ']);
    expect(skips(decideSlots(w, calendar, raw, c))).toEqual(['申込めない枠（取り直さない）', '選ぶ']);
  });

  describe('「+」で一緒に取る枠', () => {
    // 同じ request・同じ choice の枠が、一緒に取る枠
    const together = (...ws: Wish[]) => ws.map((w) => ({ ...w, request: 'r1', choice: 0 }));

    it('全部空いていれば、全部選ぶ', () => {
      const ws = together(wish('2026-12-01', '09:00', '12:00'), wish('2026-12-01', '13:00', '17:00'));
      expect(skips(decideSlots(ws, calendar, raw, carry(99)))).toEqual(['選ぶ', '選ぶ']);
    });

    it('1 つでも埋まっていれば、どれも選ばない（空いている枠も選ばない）', () => {
      const ws = together(wish('2026-12-01', '09:00', '12:00'), wish('2026-12-02', '09:00', '12:00'));
      expect(skips(decideSlots(ws, calendar, raw, carry(99)))).toEqual(['一緒に取る枠のほかが取れない', '予約済み']);
    });

    it('--max の残りに全部が入らなければ、どれも選ばない。ほかの希望は選ぶ', () => {
      const ws = [...together(wish('2026-12-01', '09:00', '12:00'), wish('2026-12-01', '13:00', '17:00')), wish('2026-12-03', '09:00', '12:00')];
      expect(skips(decideSlots(ws, calendar, raw, carry(1)))).toEqual(['--max の上限', '--max の上限', '選ぶ']);
    });
  });

  it('この実行で選んだ枠（carry.chosen）は、別の希望でも選ばない', () => {
    const c: Carry = { remaining: 99, unavailable: new Set(), chosen: new Set([`${ROOM}|2026-12-01|09:00-12:00`]) };
    expect(skips(decideSlots([wish('2026-12-01', '09:00', '12:00')], calendar, raw, c))).toEqual(['別の希望で選んだ枠']);
  });
});

describe('時刻の部品（--at）', () => {
  it('epochInZone: 日本時間の 09:00 は UTC の 00:00', () => {
    expect(new Date(epochInZone('2026-12-01', '09:00', 'Asia/Tokyo')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(new Date(epochInZone('2027-02-06', '23:30', 'Asia/Tokyo')).toISOString()).toBe('2027-02-06T14:30:00.000Z');
  });

  it('epochInZone: 夏時間のある地域でも合う', () => {
    expect(new Date(epochInZone('2026-07-01', '09:00', 'America/New_York')).toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(new Date(epochInZone('2026-12-01', '09:00', 'America/New_York')).toISOString()).toBe('2026-12-01T14:00:00.000Z');
  });

  it('parseAtTime', () => {
    expect(parseAtTime('9:00')).toBe('09:00');
    expect(parseAtTime('０９：００')).toBe('09:00');
    expect(parseAtTime('24:00')).toBeNull();
    expect(parseAtTime('9時')).toBeNull();
    expect(parseAtTime('09:60')).toBeNull();
  });

  it('median', () => {
    expect(median([])).toBe(0);
    expect(median([300, 100, 200])).toBe(200);
    expect(median([100, 200, 300, 400])).toBe(250);
  });

  it('sleepUntil: 時刻になるまで待ち、過ぎていれば待たない', async () => {
    const t0 = Date.now();
    await sleepUntil(t0 + 120);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(115);
    const t1 = Date.now();
    await sleepUntil(t1 - 1000);
    expect(Date.now() - t1).toBeLessThan(50);
  });

  it('sleepUntil: 時計を差し替えられる（サーバーの時計に合わせて待つ）', async () => {
    const offset = 150; // サーバーの時計が 150ms 進んでいる
    const t0 = Date.now();
    await sleepUntil(t0 + 300, () => Date.now() + offset);
    const waited = Date.now() - t0;
    expect(waited).toBeGreaterThanOrEqual(145);
    expect(waited).toBeLessThan(300); // 進んでいる分だけ、早く着く
  });

  it('clockString', () => {
    expect(clockString(Date.UTC(2026, 11, 1, 0, 0, 0, 7), 'Asia/Tokyo')).toBe('09:00:00.007');
  });
});

describe('サーバーの時計のずれ（応答の Date ヘッダ）', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it('Date ヘッダから、サーバーが PC より進んでいる分を測る', async () => {
    const page = await (await browser.newContext()).newPage();
    const site = { ...loadSiteConfig(), pauseMs: [0, 0] as [number, number] };
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ita-test-')); // 一時領域に作る（プロジェクトの中には作らない）
    const session = new Session(page, site, runDir, 'T-');
    // サーバーが 5 秒進んでいるつもりの応答を返す
    await page.route('http://clock.test/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', headers: { date: new Date(Date.now() + 5000).toUTCString() }, body: '<html><body>ok</body></html>' }),
    );
    await page.goto('http://clock.test/a');
    await page.goto('http://clock.test/b');
    expect(session.clockSamples.length).toBeGreaterThanOrEqual(2);
    // Date は秒に切り捨てられるので、+0.5 秒の補正をして、±1 秒の範囲に入る
    expect(Math.abs(session.clockOffsetMs() - 5000)).toBeLessThan(1000);
    // 消すのは、このテストが一時領域に作ったディレクトリだけ
    expect(runDir.startsWith(os.tmpdir())).toBe(true);
    fs.rmSync(runDir, { recursive: true, force: true });
  });
});

/** src の中の .ts ファイルを、{ 相対パス: 中身 } で返す。 */
function sources(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.ts')) out[path.relative(path.join(root, 'src'), p).replace(/\\/g, '/')] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(path.join(root, 'src'));
  return out;
}

describe('確定ボタンを押す処理は、1 か所からしか呼べない', () => {
  it('ConfirmPage の操作は、read と、確定の agreeAndSubmit（と、その続きの private）だけ', () => {
    expect(Object.getOwnPropertyNames(ConfirmPage.prototype).sort()).toEqual(['afterSubmit', 'agreeAndSubmit', 'constructor', 'read']);
  });

  it('agreeAndSubmit が出てくるのは、定義の ConfirmPage.ts と、呼び出しの book.ts だけ', () => {
    const files = Object.entries(sources())
      .filter(([, text]) => text.includes('agreeAndSubmit'))
      .map(([file]) => file)
      .sort();
    expect(files).toEqual(['book.ts', 'pages/ConfirmPage.ts']);
  });

  it('book.ts の呼び出しは 1 か所で、--submit が true・全項目一致・確定ボタンあり、の分岐の中にある', () => {
    const book = sources()['book.ts'];
    const calls = [...book.matchAll(/\.agreeAndSubmit\(\)/g)];
    expect(calls).toHaveLength(1);
    const before = book.slice(0, calls[0].index);
    const branchStart = before.lastIndexOf('if (opts.submit === true)');
    expect(branchStart).toBeGreaterThan(-1);
    const branch = before.slice(branchStart);
    expect(branch).toContain('if (!ok)'); // 不一致なら押さない
    expect(branch).toContain('confirmRaw?.buttons?.confirm'); // 確定ボタンが無ければ押さない
    expect(branch).toContain("status: 'stopped'");
  });

  it('「確定ボタン」を押す指定が出てくるのは ConfirmPage.ts だけ。「付帯予約ボタン」を押す処理はどこにも無い', () => {
    const src = sources();
    const clickers = Object.entries(src).filter(([, t]) => /getByRole\('link', \{ name: '確定ボタン' \}\)/.test(t)).map(([f]) => f);
    expect(clickers).toEqual(['pages/ConfirmPage.ts']);
    for (const [file, text] of Object.entries(src)) {
      expect(/name: '付帯予約/.test(text), `${file} に、付帯予約ボタンを押す処理がある`).toBe(false);
      expect(/#?img_futai|FutaiYoyaku/.test(text), `${file} に、付帯予約の操作がある`).toBe(false);
    }
  });

  it('book.ts の外（cli.ts）は、submit を true にするのが --submit のときだけ', () => {
    const cli = sources()['cli.ts'];
    expect(cli).toContain('submit: values.submit === true');
  });
});

describe('CLI の引数（ブラウザを開く前に止まるもの）', () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(root, 'src/cli.ts'), ...args], { encoding: 'utf8', timeout: 30000 });
  const sample = path.join(root, 'examples/sample.txt');

  it('book 以外に --submit / --at / --max は付けられない', () => {
    for (const flag of [['--submit'], ['--at', '09:00'], ['--max', '1']]) {
      const r = run('check', sample, ...flag);
      expect(r.status, flag.join(' ')).toBe(1);
      expect(r.stderr).toContain('book のオプション');
    }
  });

  it('--at の形が違えばエラー', () => {
    const r = run('book', sample, '--attendees', '1', '--manual-login', '--at', '25:00');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('HH:MM');
  });

  it('--max は 1 以上の整数', () => {
    expect(run('book', sample, '--attendees', '1', '--manual-login', '--max', '0').status).toBe(1);
  });

  it('--at の時刻が過ぎていれば、ブラウザを開かずにエラー', () => {
    // 2000-01-08 は土曜日。今日（2000-01-01）の 09:00 は、すでに過ぎている
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ita-test-'));
    const file = path.join(dir, 'in.txt');
    fs.writeFileSync(file, '1/8(土)9:00-12:00 @仲宿地域センターレク\n');
    const r = run('book', file, '--attendees', '1', '--manual-login', '--today', '2000-01-01', '--at', '09:00');
    fs.rmSync(dir, { recursive: true, force: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('すでに過ぎています');
  });

  it('入場者数が正しくなければ、ブラウザを開かずにエラー（--submit があっても）', () => {
    // 手元の config/site.yaml に入場者数が書いてあっても通り抜けないよう、正しくない値を渡す
    const r = run('book', sample, '--attendees', '0', '--manual-login', '--submit');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('入場者数');
  });
});
