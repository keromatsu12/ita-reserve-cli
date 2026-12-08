import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadSiteConfig, parseRunWindow } from '../src/config.ts';
import { holidaysOf, isHoliday, runWindowError } from '../src/runWindow.ts';
import { epochInZone } from '../src/util.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const TZ = 'Asia/Tokyo';
const w = parseRunWindow({});
const at = (date: string, time: string) => epochInZone(date, time, TZ);

describe('祝日の計算', () => {
  it('2026 年の祝日（シルバーウィークの国民の休日、5/6 の振替休日を含む）', () => {
    expect([...holidaysOf(2026)].sort()).toEqual([
      '2026-01-01', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20', '2026-04-29',
      '2026-05-03', '2026-05-04', '2026-05-05', '2026-05-06', '2026-07-20', '2026-08-11',
      '2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12', '2026-11-03', '2026-11-23',
    ]);
  });

  it('日曜の祝日の翌日は振替休日（2027-03-21 の春分の日 → 3/22）', () => {
    expect(isHoliday('2027-03-21')).toBe(true);
    expect(isHoliday('2027-03-22')).toBe(true);
    expect(isHoliday('2027-03-23')).toBe(false);
  });

  it('設定の extraHolidays を休日に足せる', () => {
    expect(isHoliday('2026-12-01')).toBe(false);
    expect(isHoliday('2026-12-01', ['2026-12-01'])).toBe(true);
  });
});

describe('動かしてよい時間（runWindow）', () => {
  it('初期値は、平日の 09:00〜24:00', () => {
    expect(w).toEqual({ start: '09:00', end: '24:00', weekdaysOnly: true, extraHolidays: [] });
  });

  it('config/site.yaml の値は、土日・祝日も含めて 09:00〜24:00（2026-12-06 に、土日も動かすことにした）', () => {
    const site = loadSiteConfig(path.join(root, 'config/site.yaml'));
    expect(site.runWindow).toMatchObject({ start: '09:00', end: '24:00', weekdaysOnly: false });
  });

  it('平日は 09:00 から 23:59 まで動かせる。0:00〜8:59 は動かさない', () => {
    // 2026-12-01 は火曜日
    expect(runWindowError(at('2026-12-01', '09:00'), w, TZ)).toBeNull();
    expect(runWindowError(at('2026-12-01', '23:59'), w, TZ)).toBeNull();
    expect(runWindowError(at('2026-12-01', '08:59'), w, TZ)).toContain('09:00〜24:00 の外');
    expect(runWindowError(at('2026-12-02', '00:00'), w, TZ)).toContain('09:00〜24:00 の外');
  });

  it('土日・祝日は、時刻にかかわらず動かさない', () => {
    expect(runWindowError(at('2026-12-05', '10:00'), w, TZ)).toContain('土日');
    expect(runWindowError(at('2026-12-06', '10:00'), w, TZ)).toContain('土日');
    expect(runWindowError(at('2026-11-23', '10:00'), w, TZ)).toContain('祝日');
  });

  it('日付と時刻は、サイトのタイムゾーンで見る（UTC の 2026-12-01 01:00 は、日本の 10:00）', () => {
    expect(runWindowError(Date.UTC(2026, 11, 1, 1, 0), w, TZ)).toBeNull();
  });

  it('設定の形が違えばエラー', () => {
    expect(() => parseRunWindow({ start: '9時' })).toThrow('runWindow.start');
    expect(() => parseRunWindow({ start: '12:00', end: '09:00' })).toThrow('end より前');
    expect(() => parseRunWindow({ extraHolidays: ['12/1'] })).toThrow('extraHolidays');
  });
});

describe('CLI は、動かしてよい時間の外では、ブラウザを開かずに止まる', () => {
  // 手元の設定に左右されないよう、平日だけ動かす設定を別に作って渡す
  const weekdaySite = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ita-site-')), 'site.yaml');
  fs.writeFileSync(weekdaySite, fs.readFileSync(path.join(root, 'config/site.yaml'), 'utf8').replace(/weekdaysOnly: *false/, 'weekdaysOnly: true'));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(root, 'src/cli.ts'), ...args], {
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, ITA_SITE_CONFIG: weekdaySite },
    });
  const withInput = (line: string, fn: (file: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ita-test-'));
    const file = path.join(dir, 'in.txt');
    fs.writeFileSync(file, `${line}\n`);
    try {
      fn(file);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('--at 09:00 は、ログインが 08:55 になるので止まる', () => {
    // 2099-12-01 は火曜日
    withInput('12/8(火)9:00-12:00 @仲宿地域センターレク', (file) => {
      const r = run('book', file, '--attendees', '1', '--manual-login', '--today', '2099-12-01', '--at', '09:00');
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('ログインの時刻');
      expect(r.stderr).toContain('サイトにはつないでいません');
    });
  });

  it('--at の日が土曜日なら止まる', () => {
    // 2099-12-05 は土曜日
    withInput('12/8(火)9:00-12:00 @仲宿地域センターレク', (file) => {
      const r = run('book', file, '--attendees', '1', '--manual-login', '--today', '2099-12-05', '--at', '10:00');
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('土日');
    });
  });
});
