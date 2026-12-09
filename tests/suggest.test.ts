import { describe, expect, it } from 'vitest';
import type { CheckResult } from '../src/check.ts';
import { isHalfRoom, loadFacilityConfig, parseFacilityConfig } from '../src/config.ts';
import { parseWishes } from '../src/parse.ts';
import { filterForPeople, filterSuggestRows, formatSuggestions, hasMirror, mergeFullRows, mirrorFirst, summarize, wishFileOf, withMirrorLabels } from '../src/suggest.ts';

const cfg = loadFacilityConfig();
const TODAY = '2026-12-06';

describe('filterSuggestRows（書いた施設と定員で絞る）', () => {
  const r = parseWishes('2/20(土)夜 @板橋第1\n2/21(日)午後', cfg, TODAY, { suggest: true });
  const row = (date: string, start: string, end: string, room: string, capacity: number | null): CheckResult => ({
    date, slot: '', start, end, facility: room, room, sourceLine: 1, request: '', choice: 0, status: '空き', capacity,
  });
  const rows = [
    row('2027-02-20', '18:00', '21:30', '板橋地域センター第１レクホール', 80),
    row('2027-02-20', '18:00', '21:30', '板橋地域センター第２レクホール', 80), // 「半面」を選ぶと表に出るが、書いていない
    row('2027-02-21', '13:00', '17:00', '仲宿地域センターレクホール', 140),
    row('2027-02-21', '13:00', '17:00', '前野ホール第１レクホ－ル', 50),
    row('2027-02-21', '13:00', '17:00', '設定に無い部屋', null),
  ];
  const rooms = (rs: CheckResult[]) => rs.map((x) => x.room);

  it('@施設 を書いた日・時間帯は書いた施設だけ、書かなかった日・時間帯は全部を残す', () => {
    expect(rooms(filterSuggestRows(rows, r.wishes, r.openLines, cfg))).toEqual([
      '板橋地域センター第１レクホール', '仲宿地域センターレクホール', '前野ホール第１レクホ－ル', '設定に無い部屋',
    ]);
  });

  it('--min より定員が少ない施設を除く（定員が分からない行は残す）', () => {
    expect(rooms(filterSuggestRows(rows, r.wishes, r.openLines, cfg, { minCapacity: 100 }))).toEqual(['仲宿地域センターレクホール', '設定に無い部屋']);
  });

  it('--half は「半面」（第１・第２）の部屋だけを残す', () => {
    expect(rooms(filterSuggestRows(rows, r.wishes, r.openLines, cfg, { halfOnly: true }))).toEqual(['板橋地域センター第１レクホール', '前野ホール第１レクホ－ル']);
  });

  // 鏡の有無は設定に書く。テストでは、前野第1 だけ鏡あり・仲宿は鏡なしにした設定を使う
  const withMirror = {
    ...cfg,
    facilities: cfg.facilities.map((f) => ({ ...f, mirror: f.name === '前野ホール第1レク' ? true : f.name === '仲宿地域センターレク' ? false : null })),
  };

  it('--mirror は鏡ありの部屋だけを残す（鏡なし・分からない部屋は除く）', () => {
    expect(rooms(filterSuggestRows(rows, r.wishes, r.openLines, withMirror, { mirrorOnly: true }))).toEqual(['前野ホール第１レクホ－ル']);
  });

  it('withMirrorLabels: 鏡の有無が分かる部屋だけ、表示の名前に足す', () => {
    const labeled = withMirrorLabels([{ ...rows[3], facility: '前野ホール第1レクホ-ル(50名)' }, { ...rows[2], facility: '仲宿地域センターレクホール(140名)' }, rows[4]], withMirror);
    expect(labeled.map((x) => x.facility)).toEqual(['前野ホール第1レクホ-ル(50名・鏡あり)', '仲宿地域センターレクホール(140名・鏡なし)', '設定に無い部屋']);
  });

  it('mirrorFirst: 鏡ありの部屋を先に並べ、ほかは元の順のまま', () => {
    expect(rooms(mirrorFirst(rows, withMirror))).toEqual([
      '前野ホール第１レクホ－ル', '板橋地域センター第１レクホール', '板橋地域センター第２レクホール', '仲宿地域センターレクホール', '設定に無い部屋',
    ]);
  });

  it('isHalfRoom: 部屋名に第１・第２があれば半面', () => {
    expect(isHalfRoom('志村コミュホール第２レクホール')).toBe(true);
    expect(isHalfRoom('仲宿地域センターレクホール')).toBe(false);
  });

  it('設定の mirror は true / false / 書かない（分からない）だけ', () => {
    const base = { slots: [{ name: '午前', start: '09:00', end: '12:00' }], facilities: [{ name: 'a', type: 't', place: 'p', room: 'r' }] };
    expect(parseFacilityConfig(base).facilities[0].mirror).toBeNull();
    expect(parseFacilityConfig({ ...base, facilities: [{ ...base.facilities[0], mirror: true }] }).facilities[0].mirror).toBe(true);
    expect(() => parseFacilityConfig({ ...base, facilities: [{ ...base.facilities[0], mirror: 'あり' }] })).toThrow('mirror');
  });
});

describe('全面と人数', () => {
  const r = parseWishes('2/20(土)夜', cfg, TODAY, { suggest: true });
  const row = (room: string, capacity: number, status = '空き'): CheckResult => ({
    date: '2027-02-20', slot: '夜間', start: '18:00', end: '21:30', facility: `${room}(${capacity}名)`, room, sourceLine: 1, request: '', choice: 0, status, capacity,
  });
  const rows = [
    row('仲宿地域センターレクホール', 140),
    row('板橋地域センター第１レクホール', 80),
    row('板橋地域センター第２レクホール', 80),
    row('志村コミュホール第１レクホール', 150),
    row('志村コミュホール第２レクホール', 150, '予約済み'),
  ];

  it('mergeFullRows: 第１・第２を 1 行にまとめる。両方空いているときだけ「空き」、定員は足す', () => {
    expect(mergeFullRows(rows, cfg).map((x) => [x.room, x.status, x.capacity])).toEqual([
      ['仲宿地域センターレクホール', '空き', 140],
      ['板橋地域センター第１レクホール + 板橋地域センター第２レクホール', '空き', 160],
      ['志村コミュホール第１レクホール + 志村コミュホール第２レクホール', '予約済み', 300],
    ]);
  });

  it('filterForPeople: 15 名までは半面、それより多ければ全面。どちらも定員が人数より少ない施設は除く', () => {
    expect(filterForPeople(10, 15)).toEqual({ halfOnly: true, minCapacity: 10 });
    expect(filterForPeople(15, 15)).toEqual({ halfOnly: true, minCapacity: 15 });
    expect(filterForPeople(16, 15)).toEqual({ full: true, minCapacity: 16 });
  });

  it('全面で絞ると、全面の行と、もともと 1 部屋の施設が残る。定員は足したもので比べる', () => {
    const full = filterSuggestRows(rows, r.wishes, r.openLines, cfg, { full: true, minCapacity: 150 });
    expect(full.map((x) => x.room)).toEqual(['板橋地域センター第１レクホール + 板橋地域センター第２レクホール', '志村コミュホール第１レクホール + 志村コミュホール第２レクホール']);
  });

  it('全面の鏡は、どちらかにあればよい。表示に「全面」を付ける', () => {
    expect(hasMirror(cfg, '板橋地域センター第１レクホール + 板橋地域センター第２レクホール')).toBe(true); // 第2 に鏡
    expect(hasMirror(cfg, '志村コミュホール第１レクホール + 志村コミュホール第２レクホール')).toBe(false); // 図面に記載なし
    const [merged] = withMirrorLabels(mergeFullRows(rows.slice(1, 3), cfg), cfg);
    expect(merged.facility).toBe('板橋地域センター第１レクホール(80名) + 板橋地域センター第２レクホール(80名)（全面・鏡あり）');
  });

  it('全面の行は、book 用のファイルに「+」でつないで書く（両方取れるときだけ申込む）', () => {
    const text = wishFileOf(mergeFullRows(rows, cfg), cfg, { checkedAt: 'x', loggedIn: true, path: 'p' });
    expect(text).toContain('# 2/20(土)18:00-21:30 @板橋地域センター第1レク + 板橋地域センター第2レク  #');
    expect(text).toContain('@板橋地域センター第1レク + 板橋地域センター第2レク / 仲宿地域センターレク  # どれか 1 つ');
    const line = text.split('\n').find((l) => l.includes(' / '))!.replace(/^# /, '');
    expect(parseWishes(line, cfg, TODAY).errors).toEqual([]);
  });

  it('設定の鏡の有無（ドライブの一覧から写した値）', () => {
    const mirror = (name: string) => cfg.facilities.find((f) => f.name === name)!.mirror;
    expect(mirror('板橋地域センター第2レク')).toBe(true);
    expect(mirror('板橋地域センター第1レク')).toBeNull();
    expect(mirror('志村コミュニティホール第2レク')).toBeNull();
    expect(cfg.facilities.filter((f) => f.mirror === true)).toHaveLength(15);
  });
});

describe('parseWishes（allFacilities）', () => {
  it('@施設 の無い行を、設定の全部の部屋に広げる', () => {
    const r = parseWishes('2/20(土)18:00-21:30', cfg, TODAY, { suggest: true });
    expect(r.errors).toEqual([]);
    expect(r.wishes).toHaveLength(cfg.facilities.length);
    expect(r.wishes.every((w) => w.date === '2027-02-20' && w.slot === '夜間')).toBe(true);
  });
  it('午前〜午後にまたがる行は、区分 × 部屋に広げる', () => {
    const r = parseWishes('2/6(土)9:00-17:00', cfg, TODAY, { suggest: true });
    expect(r.wishes).toHaveLength(cfg.facilities.length * 2);
  });
  it('@施設 を書いた行は、書いた施設だけ（「/」「+」で並べた全部）にする', () => {
    const r = parseWishes('2/6(土)9:00-12:00 @仲宿地域センターレク / 板橋第1 + 板橋第2\n2/6(土)13:00-17:00', cfg, TODAY, { suggest: true });
    expect(r.errors).toEqual([]);
    expect(r.wishes.filter((w) => w.sourceLine === 1).map((w) => w.facility)).toEqual(['仲宿地域センターレク', '板橋地域センター第1レク', '板橋地域センター第2レク']);
    expect(r.openLines).toEqual([2]);
  });
  it('suggest でないときは、@施設 の無い行はエラー', () => {
    const r = parseWishes('2/6(土)9:00-12:00', cfg, TODAY);
    expect(r.wishes).toEqual([]);
    expect(r.errors[0].message).toContain('施設がありません');
  });
});

const res = (date: string, slot: string, start: string, end: string, facility: string, status: string): CheckResult => ({
  date, slot, start, end, facility, room: facility, sourceLine: 1, request: `${date}|${start}`, choice: 0, status,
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

describe('メモの「#」', () => {
  it('「#」で始まる行は、知らせずに飛ばす。行の後ろの「# …」はメモとして読み飛ばす', () => {
    const r = parseWishes('# 候補\n#2/6(土)13:00-17:00 @志村第2\n2/20(土)18:00-21:30 @板橋第1  # 80名', cfg, TODAY);
    expect(r.skipped).toEqual([]);
    expect(r.errors).toEqual([]);
    expect(r.wishes.map((w) => [w.date, w.facility])).toEqual([['2027-02-20', '板橋地域センター第1レク']]);
  });
});

describe('wishFileOf（book 用のファイル）', () => {
  const row = (date: string, start: string, end: string, room: string, label: string, status: string): CheckResult => ({
    date, slot: start === '18:00' ? '夜間' : '午後', start, end, facility: label, room, sourceLine: 1, request: `${date}|${start}`, choice: 0, status, capacity: Number(/(\d+)名/.exec(label)?.[1] ?? NaN) || null,
  });
  const rows = [
    row('2027-02-20', '18:00', '21:30', '板橋地域センター第1レクホール', '板橋地域センター第1レクホール(80名)', '空き'),
    row('2027-02-20', '18:00', '21:30', '仲宿地域センターレクホール', '仲宿地域センターレクホール(140名)', '予約済み'),
    row('2027-02-20', '18:00', '21:30', '知らないホール', '知らないホール(10名)', '空き'),
    row('2027-02-06', '13:00', '17:00', '仲宿地域センターレクホール', '仲宿地域センターレクホール(140名)', '予約済み'),
  ];
  const text = wishFileOf(rows, cfg, { checkedAt: '2026/12/6 15:00:00', loggedIn: true, path: 'wishes/x.txt' });

  it('そのまま book に渡しても、何も申込まない（行は全部「#」で止めてある）', () => {
    const r = parseWishes(text, cfg, TODAY);
    expect(r.wishes).toEqual([]);
    expect(r.errors).toEqual([]);
    expect(r.skipped).toEqual([]);
  });

  it('取れそうな枠だけを、設定の呼び名で書く。設定に無い施設はメモにする', () => {
    expect(text).toContain('# 2/20(土)18:00-21:30 @板橋地域センター第1レク  # 板橋地域センター第1レクホール(80名)');
    expect(text).not.toContain('@仲宿');
    expect(text).not.toContain('2/6(');
    expect(text).toContain('設定に無い施設なので book に渡せない: 知らないホール(10名)');
    expect(text).toContain('npm start -- book wishes/x.txt');
  });

  it('先頭の「# 」を消した行は、その枠の希望として読める', () => {
    const line = text.split('\n').find((l) => l.includes('@板橋'))!.replace(/^# /, '');
    const r = parseWishes(line, cfg, TODAY);
    expect(r.wishes).toMatchObject([{ date: '2027-02-20', slot: '夜間', facility: '板橋地域センター第1レク', room: '板橋地域センター第１レクホール' }]);
  });

  it('取れそうな施設が 2 つ以上あれば、定員の大きい順に「/」で並べた行も書く（そのまま第 2 希望として読める）', () => {
    const two = [...rows, row('2027-02-20', '18:00', '21:30', '仲宿地域センターレクホール', '仲宿地域センターレクホール(140名)', '空き')];
    const t = wishFileOf(two, cfg, { checkedAt: 'x', loggedIn: true, path: 'p' });
    const line = t.split('\n').find((l) => l.includes(' / '))!;
    expect(line).toBe('# 2/20(土)18:00-21:30 @仲宿地域センターレク / 板橋地域センター第1レク  # どれか 1 つ（鏡ありが先、定員の大きい順）');
    const r = parseWishes(line.replace(/^# /, ''), cfg, TODAY);
    expect(r.wishes.map((w) => [w.facility, w.choice])).toEqual([['仲宿地域センターレク', 0], ['板橋地域センター第1レク', 1]]);
  });

  it('取れそうな枠が無ければ、そう書く', () => {
    expect(wishFileOf([rows[1]], cfg, { checkedAt: 'x', loggedIn: true, path: 'p' })).toContain('取れそうな枠はありませんでした');
  });
});
