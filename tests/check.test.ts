import { describe, expect, it } from 'vitest';
import { groupByPlace, monthStarts } from '../src/check.ts';
import { loadFacilityConfig, parseFacilityConfig, suggestFacilities } from '../src/config.ts';
import { parseWishes } from '../src/parse.ts';
import { formatTable } from '../src/util.ts';

const cfg = loadFacilityConfig();

describe('groupByPlace', () => {
  it('同じ場所（地域センター）の 3 館は 1 つのまとまりになり、部屋が 3 つ入る', () => {
    const r = parseWishes(
      `2/6(土)18:00-21:30 @仲宿地域センターレク
2/20(土)9:00-12:00 @富士見地域センターレク
2/28(日)13:00-17:00 @清水地域センターレク
2/28(日)9:00-12:00 @清水地域センターレク`,
      cfg,
      '2026-11-30',
    );
    const groups = groupByPlace(r.wishes, cfg);
    expect(groups).toHaveLength(1);
    expect(groups[0].rooms).toEqual(['仲宿地域センターレクホール', '富士見地域センターレクホール', '清水地域センターレクホール']);
    expect(groups[0].wishes).toHaveLength(4);
  });
});

describe('groupByPlace の部屋の上限', () => {
  const all = parseWishes('2/6(土)9:00-12:00', cfg, '2026-11-30', { allFacilities: true }).wishes;
  it('部屋選択の 17 部屋を 6 部屋ずつに分ける（6・6・5）。第１・第２は同じまとまりに入る', () => {
    const groups = groupByPlace(all, cfg, 6);
    expect(groups.map((g) => g.rooms.length)).toEqual([6, 6, 5]);
    const selectOf = (room: string) => cfg.facilities.find((f) => f.room === room)!.selectRoom;
    for (const g of groups) expect(g.wishes.every((w) => g.rooms.includes(selectOf(w.room)))).toBe(true);
    expect(groups.flatMap((g) => g.wishes)).toHaveLength(28);
  });
  it('同じ部屋の希望が増えても、まとまりは増えない', () => {
    const two = parseWishes('2/6(土)9:00-17:00 @仲宿地域センターレク', cfg, '2026-11-30').wishes;
    expect(groupByPlace(two, cfg, 1)).toHaveLength(1);
  });
});

describe('monthStarts', () => {
  it('同じ月の希望は 1 回にまとめる', () => {
    expect(monthStarts(['2027-02-06', '2027-02-28', '2027-02-11'], '2026-11-30')).toEqual(['2027-02-01']);
  });
  it('月が違えば別々に、古い順で', () => {
    expect(monthStarts(['2027-03-06', '2027-02-11'], '2026-11-30')).toEqual(['2027-02-01', '2027-03-01']);
  });
  it('今月は、月の 1 日ではなく今日から（過去の日付を選ばない）', () => {
    expect(monthStarts(['2026-12-20'], '2026-12-05')).toEqual(['2026-12-05']);
  });
});

describe('設定', () => {
  it('同梱の設定を読める（3 館が先頭・ホールは 28・部屋選択は 17・3 区分）', () => {
    expect(cfg.facilities.slice(0, 3).map((f) => f.name)).toEqual(['仲宿地域センターレク', '富士見地域センターレク', '清水地域センターレク']);
    expect(new Set(cfg.facilities.map((f) => f.room)).size).toBe(28);
    expect(new Set(cfg.facilities.map((f) => f.selectRoom)).size).toBe(17);
  });
  it('selectRoom を省くと room と同じ。「半面」の第１・第２は、同じ selectRoom を持つ', () => {
    const shimura = cfg.facilities.filter((f) => f.name.startsWith('志村コミュニティホール'));
    expect(shimura.map((f) => f.room)).toEqual(['志村コミュホール第１レクホール', '志村コミュホール第２レクホール']);
    expect(new Set(shimura.map((f) => f.selectRoom))).toEqual(new Set(['志村コミュニティホールレクリエーションホール半面']));
    expect(cfg.facilities[0].selectRoom).toBe(cfg.facilities[0].room);
    expect(cfg.slots.map((s) => s.name)).toEqual(['午前', '午後', '夜間']);
  });
  it('部屋名が無い設定は、どこが悪いか言って止める', () => {
    expect(() => parseFacilityConfig({ slots: [{ name: 'a', start: '09:00', end: '12:00' }], facilities: [{ name: 'x', type: 't', place: 'p' }] })).toThrow('facilities[0].room');
  });
  it('時刻が HH:MM でない設定を止める', () => {
    expect(() => parseFacilityConfig({ slots: [{ name: 'a', start: '9:00', end: '12:00' }], facilities: [] })).toThrow('HH:MM');
  });
  it('呼び名の候補は、似ているものが先', () => {
    expect(suggestFacilities(cfg, '富士見センター')[0]).toBe('富士見地域センターレク');
  });
});

describe('formatTable', () => {
  it('全角を 2 桁として桁をそろえる', () => {
    const t = formatTable(['日付', '結果'], [['2027-02-06', '空き']]).split('\n');
    expect(t[0]).toBe('日付        結果');
    expect(t[2]).toBe('2027-02-06  空き');
  });
});
