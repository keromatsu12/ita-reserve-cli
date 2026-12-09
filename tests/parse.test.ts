import { describe, expect, it } from 'vitest';
import { loadFacilityConfig } from '../src/config.ts';
import { inferDate, parseWishes, splitSlots } from '../src/parse.ts';

const cfg = loadFacilityConfig();
const TODAY = '2026-11-30';

const EXAMPLE = `2/6(土)18:00-21:30 @仲宿地域センターレク
2/11(木・祝)18:00-21:30 @仲宿地域センターレク
2/20(土)9:00-12:00 @富士見地域センターレク
2/28(日)13:00-17:00 @清水地域センターレク`;

describe('入力の例 4 行', () => {
  const r = parseWishes(EXAMPLE, cfg, TODAY);

  it('エラーも飛ばした行も無い', () => {
    expect(r.errors).toEqual([]);
    expect(r.skipped).toEqual([]);
  });

  it('年は、曜日が合う今日以降でいちばん近い年（2027）になる', () => {
    expect(r.wishes.map((w) => w.date)).toEqual(['2027-02-06', '2027-02-11', '2027-02-20', '2027-02-28']);
  });

  it('時間帯の区分・開始・終了・施設・部屋・行番号が入る', () => {
    expect(r.wishes[0]).toEqual({
      date: '2027-02-06',
      slot: '夜間',
      start: '18:00',
      end: '21:30',
      facility: '仲宿地域センターレク',
      room: '仲宿地域センターレクホール',
      sourceLine: 1,
      request: '1|夜間',
      choice: 0,
    });
    expect(r.wishes.map((w) => [w.slot, w.room, w.sourceLine])).toEqual([
      ['夜間', '仲宿地域センターレクホール', 1],
      ['夜間', '仲宿地域センターレクホール', 2],
      ['午前', '富士見地域センターレクホール', 3],
      ['午後', '清水地域センターレクホール', 4],
    ]);
  });
});

describe('書き方の揺れ', () => {
  const one = (line: string) => parseWishes(line, cfg, TODAY);

  it.each([
    ['全角の数字・コロン・＠・括弧', '２／６（土）１８：００－２１：３０ ＠仲宿地域センターレク'],
    ['波ダッシュ', '2/6(土)18:00〜21:30 @仲宿地域センターレク'],
    ['チルダ', '2/6(土)18:00~21:30 @仲宿地域センターレク'],
    ['長音記号', '2/6(土)18:00ー21:30 @仲宿地域センターレク'],
    ['区切りの前後の空白', '2/6(土) 18:00 - 21:30 @ 仲宿地域センターレク'],
    ['全角の括弧と曜日の補足', '2/6（土・祝）18:00-21:30 @仲宿地域センターレク'],
  ])('%s', (_name, line) => {
    const r = one(line);
    expect(r.errors).toEqual([]);
    expect(r.wishes).toHaveLength(1);
    expect(r.wishes[0]).toMatchObject({ date: '2027-02-06', slot: '夜間', start: '18:00', end: '21:30' });
  });

  it('別名でも引ける', () => {
    expect(one('2/6(土)18:00-21:30 @仲宿地域センターレクリエーションホール').wishes[0].room).toBe('仲宿地域センターレクホール');
  });

  it('CRLF の改行・空行を受ける', () => {
    const r = parseWishes('2/6(土)18:00-21:30 @仲宿地域センターレク\r\n\r\n2/20(土)9:00-12:00 @富士見地域センターレク\r\n', cfg, TODAY);
    expect(r.wishes.map((w) => w.sourceLine)).toEqual([1, 3]);
    expect(r.skipped).toEqual([]);
  });
});

describe('枠として読めない行', () => {
  it('飛ばして、何行目かを返す', () => {
    const r = parseWishes(`希望の枠です\n2/6(土)18:00-21:30 @仲宿地域センターレク\n\nよろしくお願いします`, cfg, TODAY);
    expect(r.wishes).toHaveLength(1);
    expect(r.skipped).toEqual([
      { line: 1, text: '希望の枠です' },
      { line: 4, text: 'よろしくお願いします' },
    ]);
    expect(r.errors).toEqual([]);
  });
});

describe('エラーにする行', () => {
  it('曜日が合わない', () => {
    const r = parseWishes('2/6(日)18:00-21:30 @仲宿地域センターレク', cfg, TODAY);
    expect(r.wishes).toEqual([]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ line: 1 });
    expect(r.errors[0].message).toContain('曜日が合いません');
    expect(r.errors[0].message).toContain('土曜日');
  });

  it('施設の呼び名が設定に無い（候補を出す）', () => {
    const r = parseWishes('2/6(土)18:00-21:30 @仲宿地域センターレッスン', cfg, TODAY);
    expect(r.wishes).toEqual([]);
    expect(r.errors[0].message).toContain('config/facilities.yaml');
    expect(r.errors[0].message).toContain('仲宿地域センターレク'); // 候補
  });

  it('どの区分にも合わない時間', () => {
    for (const time of ['10:00-12:00', '9:00-11:00', '18:00-22:00', '14:00-17:00']) {
      const r = parseWishes(`2/6(土)${time} @仲宿地域センターレク`, cfg, TODAY);
      expect(r.wishes, time).toEqual([]);
      expect(r.errors[0].message, time).toContain('どの区分にも合いません');
    }
  });

  it('終了が開始より前', () => {
    const r = parseWishes('2/6(土)21:30-18:00 @仲宿地域センターレク', cfg, TODAY);
    expect(r.errors[0].message).toContain('時刻が正しくありません');
  });

  it('存在しない日付（2/30）', () => {
    const r = parseWishes('2/30(土)18:00-21:30 @仲宿地域センターレク', cfg, TODAY);
    expect(r.errors).toHaveLength(1);
  });

  it('エラーの行があっても、ほかの行は読む', () => {
    const r = parseWishes('2/6(日)18:00-21:30 @仲宿地域センターレク\n2/6(土)18:00-21:30 @仲宿地域センターレク', cfg, TODAY);
    expect(r.errors.map((e) => e.line)).toEqual([1]);
    expect(r.wishes.map((w) => w.sourceLine)).toEqual([2]);
  });
});

describe('年をまたぐ行', () => {
  it('12 月に読む 1 月の枠は、翌年になる', () => {
    const r = parseWishes('1/9(土)18:00-21:30 @仲宿地域センターレク', cfg, '2026-12-20');
    expect(r.errors).toEqual([]);
    expect(r.wishes[0].date).toBe('2027-01-09');
  });

  it('今日の日付そのものは、今年に含める', () => {
    expect(inferDate(11, 30, '月', '2026-11-30')).toEqual({ ok: true, date: '2026-11-30' });
  });

  it('今年の日付が過ぎていれば、来年を探す', () => {
    // 2026-03-07 は土曜。今日が 2026-12-20 なら、来年の 3/7 は日曜なので曜日の不一致
    expect(inferDate(3, 7, '土', '2026-12-20').ok).toBe(false);
    expect(inferDate(3, 6, '土', '2026-12-20')).toEqual({ ok: true, date: '2027-03-06' });
  });

  it('2/29 は次のうるう年を探す', () => {
    expect(inferDate(2, 29, '火', '2027-12-01')).toEqual({ ok: true, date: '2028-02-29' });
  });
});

describe('区分をまたぐ時間', () => {
  it('13:00-21:30 は午後と夜間に分ける', () => {
    const r = parseWishes('2/6(土)13:00-21:30 @仲宿地域センターレク', cfg, TODAY);
    expect(r.errors).toEqual([]);
    expect(r.wishes.map((w) => [w.slot, w.start, w.end, w.sourceLine])).toEqual([
      ['午後', '13:00', '17:00', 1],
      ['夜間', '18:00', '21:30', 1],
    ]);
  });

  it('9:00-21:30 は 3 つに分ける', () => {
    const r = parseWishes('2/6(土)9:00-21:30 @仲宿地域センターレク', cfg, TODAY);
    expect(r.wishes.map((w) => w.slot)).toEqual(['午前', '午後', '夜間']);
  });

  it('splitSlots は区分の開始・終了に合うものだけを返す', () => {
    expect(splitSlots('09:00', '17:00', cfg.slots)?.map((s) => s.name)).toEqual(['午前', '午後']);
    expect(splitSlots('12:00', '17:00', cfg.slots)).toBeNull();
    expect(splitSlots('17:00', '09:00', cfg.slots)).toBeNull();
  });
});

describe('時刻の代わりの言葉', () => {
  const slotsOf = (line: string) => parseWishes(line, cfg, TODAY).wishes.map((w) => [w.slot, w.start, w.end]);

  it.each([
    ['夜', [['夜間', '18:00', '21:30']]],
    ['昼', [['午前', '09:00', '12:00'], ['午後', '13:00', '17:00']]],
    ['朝', [['午前', '09:00', '12:00']]],
    ['終日', [['午前', '09:00', '12:00'], ['午後', '13:00', '17:00'], ['夜間', '18:00', '21:30']]],
    ['午後', [['午後', '13:00', '17:00']]],
    ['夜間・午後', [['午後', '13:00', '17:00'], ['夜間', '18:00', '21:30']]],
  ])('%s', (word, expected) => {
    expect(slotsOf(`2/6(土)${word} @仲宿地域センターレク`)).toEqual(expected);
    expect(slotsOf(`2/6(土) ${word}@仲宿地域センターレク`)).toEqual(expected);
  });

  it('知らない言葉はエラー（使える言葉を出す）', () => {
    const r = parseWishes('2/6(土)夕方 @仲宿地域センターレク', cfg, TODAY);
    expect(r.wishes).toEqual([]);
    expect(r.errors[0].message).toContain('時間帯の言葉が分かりません: 夕方');
    expect(r.errors[0].message).toContain('夜');
  });
});

describe('第 2 希望（/）と一緒に取る枠（+）', () => {
  const pick = (line: string) => parseWishes(line, cfg, TODAY).wishes.map((w) => [w.facility, w.request, w.choice]);

  it('「/」の左から第 1・第 2 希望。時間帯ごとに別の希望になる', () => {
    expect(pick('2/6(土)13:00-21:30 @板橋第1 / 志村第2')).toEqual([
      ['板橋地域センター第1レク', '1|午後', 0],
      ['志村コミュニティホール第2レク', '1|午後', 1],
      ['板橋地域センター第1レク', '1|夜間', 0],
      ['志村コミュニティホール第2レク', '1|夜間', 1],
    ]);
  });

  it('「+」でまとめた施設は、同じ第何希望になる。全角の「／」「＋」も読む', () => {
    expect(pick('2/6(土)夜 ＠板橋第1 ＋ 板橋第2 ／ 志村第2')).toEqual([
      ['板橋地域センター第1レク', '1|夜間', 0],
      ['板橋地域センター第2レク', '1|夜間', 0],
      ['志村コミュニティホール第2レク', '1|夜間', 1],
    ]);
  });

  it('「+」でまとめられるのは、部屋選択で同じ部屋（半面の第１・第２）だけ', () => {
    const r = parseWishes('2/6(土)夜 @板橋第1 + 志村第2', cfg, TODAY);
    expect(r.wishes).toEqual([]);
    expect(r.errors[0].message).toContain('「+」でまとめられるのは');
  });

  it('「/」「+」の前後が空ならエラー', () => {
    expect(parseWishes('2/6(土)夜 @板橋第1 /', cfg, TODAY).errors[0].message).toContain('前後に施設がありません');
  });

  it('知らない施設が 1 つでもあればエラー', () => {
    expect(parseWishes('2/6(土)夜 @板橋第1 / どこか', cfg, TODAY).errors[0].message).toContain('どこか');
  });
});
