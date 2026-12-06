import { describe, expect, it } from 'vitest';
import type { CheckResult } from '../src/check.ts';
import { loadFacilityConfig } from '../src/config.ts';
import { parseWishes } from '../src/parse.ts';
import { formatSuggestions, summarize } from '../src/suggest.ts';

const cfg = loadFacilityConfig();
const TODAY = '2026-12-06';

describe('parseWishes（allFacilities）', () => {
  it('@施設 の無い行を、設定の全部の部屋に広げる', () => {
    const r = parseWishes('2/20(土)18:00-21:30', cfg, TODAY, { allFacilities: true });
    expect(r.errors).toEqual([]);
    expect(r.wishes).toHaveLength(cfg.facilities.length);
    expect(r.wishes.every((w) => w.date === '2027-02-20' && w.slot === '夜間')).toBe(true);
  });
  it('午前〜午後にまたがる行は、区分 × 部屋に広げる', () => {
    const r = parseWishes('2/6(土)9:00-17:00', cfg, TODAY, { allFacilities: true });
    expect(r.wishes).toHaveLength(cfg.facilities.length * 2);
  });
  it('@施設 が書いてあっても、全部の部屋に広げる', () => {
    const r = parseWishes('2/6(土)9:00-12:00 @仲宿地域センターレク', cfg, TODAY, { allFacilities: true });
    expect(r.wishes).toHaveLength(cfg.facilities.length);
  });
  it('allFacilities でないときは、@施設 の無い行はエラー', () => {
    const r = parseWishes('2/6(土)9:00-12:00', cfg, TODAY);
    expect(r.wishes).toEqual([]);
    expect(r.errors[0].message).toContain('施設がありません');
  });
});

const res = (date: string, slot: string, start: string, end: string, facility: string, status: string): CheckResult => ({
  date, slot, start, end, facility, room: facility, sourceLine: 1, status,
});

describe('summarize', () => {
  const list = summarize([
    res('2027-02-20', '夜間', '18:00', '21:30', '仲宿', '空き'),
    res('2027-02-06', '午後', '13:00', '17:00', '仲宿', '予約済み'),
    res('2027-02-20', '夜間', '18:00', '21:30', '富士見', '予約済み'),
    res('2027-02-20', '夜間', '18:00', '21:30', '清水', '空き'),
    res('2027-02-20', '夜間', '18:00', '21:30', '板橋', '申込対象外'),
    res('2027-02-20', '夜間', '18:00', '21:30', '熊野', '不明(施設を利用できません)'),
  ]);
  it('日付・時間帯の順に並べ、部屋を状態ごとに分ける', () => {
    expect(list.map((s) => `${s.date} ${s.slot}`)).toEqual(['2027-02-06 午後', '2027-02-20 夜間']);
    expect(list[1]).toMatchObject({ open: ['仲宿', '清水'], notWeb: ['板橋'], taken: 1, unknown: [{ facility: '熊野', status: '不明(施設を利用できません)' }] });
  });
  it('文にすると、取れそうな部屋が日ごとに並ぶ', () => {
    const t = formatSuggestions(list, true);
    expect(t).toContain('■ 2027-02-06(土) 午後 13:00-17:00\n  取れそう: なし');
    expect(t).toContain('取れそう（2）: 仲宿、清水');
    expect(t).toContain('空いているがウェブ不可（1）: 板橋');
    expect(t).toContain('読めず: 熊野 … 不明(施設を利用できません)');
  });
  it('ゲストで読んだときは「空いて見える」と書く', () => {
    expect(formatSuggestions(list, false)).toContain('空いて見える（2）');
  });
});
