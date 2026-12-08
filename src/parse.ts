import { type FacilityConfig, type Slot, findFacility, suggestFacilities } from './config.ts';
import { WEEKDAYS, hhmm, isoDate, weekdayOf } from './util.ts';

/** 1 つの日・時間帯・部屋の希望。 */
export interface Wish {
  /** YYYY-MM-DD */
  date: string;
  /** 時間帯の区分名（午前・午後・夜間 など。設定の slots） */
  slot: string;
  /** 区分の開始・終了（HH:MM） */
  start: string;
  end: string;
  /** LINE での呼び名（設定の name） */
  facility: string;
  /** サイト上の部屋名 */
  room: string;
  /** 入力の何行目か（1 から） */
  sourceLine: number;
}

export interface ParseResult {
  wishes: Wish[];
  /** 枠として読めなかった行（何行目か・中身） */
  skipped: { line: number; text: string }[];
  /** 枠として読めたが、受けられない行（曜日の不一致・知らない施設・区分に合わない時間など） */
  errors: { line: number; text: string; message: string }[];
}

// NFKC にしたあとの 1 行。全角の数字・コロン・＠・括弧は NFKC で半角になる。
// 例: 2/11(木・祝)18:00-21:30 @仲宿地域センターレク
const SEP = '[-\\u2010-\\u2015\\u2212\\u301c~\\u30fc]'; // - ‐ ‑ ‒ – — ― − 〜 ~ ー
const LINE_RE = new RegExp(
  `^\\s*(\\d{1,2})/(\\d{1,2})\\s*\\(\\s*([${WEEKDAYS.join('')}])[^)]*\\)\\s*` +
    `(\\d{1,2}):(\\d{2})\\s*${SEP}\\s*(\\d{1,2}):(\\d{2})\\s*(?:@\\s*(.+?))?\\s*$`,
);

type YearResult = { ok: true; date: string } | { ok: false; message: string };

/**
 * 年を決める。曜日が合う、今日以降でいちばん近い年。
 * 今年と来年だけを探す（2/29 だけは次のうるう年まで）。それ以外の年で合う日付は、書き間違いとみなして曜日の不一致にする。
 */
export function inferDate(month: number, day: number, weekday: string, today: string): YearResult {
  const thisYear = Number(today.slice(0, 4));
  const span = month === 2 && day === 29 ? 8 : 1;
  const future: string[] = [];
  for (let y = thisYear; y <= thisYear + span; y++) {
    const iso = isoDate(y, month, day);
    if (new Date(`${iso}T00:00:00Z`).getUTCMonth() + 1 !== month) continue; // 2/30 や 2/29（平年）
    if (iso < today) continue;
    if (weekdayOf(iso) === weekday) return { ok: true, date: iso };
    future.push(iso);
  }
  if (!future.length) return { ok: false, message: `${month}/${day} という日付は、今日（${today}）以降にありません` };
  const [y] = future[0].split('-');
  return { ok: false, message: `曜日が合いません: ${y}年${month}月${day}日は${weekdayOf(future[0])}曜日です（入力は${weekday}曜日）` };
}

function minutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

/**
 * 開始〜終了を、時間帯の区分に分ける。開始が区分の開始に、終了が区分の終了に合っているときだけ。
 * 例: 13:00-21:30 → 午後・夜間。区分と区分の間（昼休みなど）は、またいでよい。
 */
export function splitSlots(start: string, end: string, slots: Slot[]): Slot[] | null {
  const i = slots.findIndex((s) => s.start === start);
  const j = slots.findIndex((s) => s.end === end);
  if (i === -1 || j === -1 || i > j) return null;
  return slots.slice(i, j + 1);
}

export interface ParseOptions {
  /**
   * 提案（suggest）用。行の施設を見ずに、設定の全部の部屋に広げる。「@施設」は省いてよい。
   * 例: 2/6(土)9:00-17:00 → 午前・午後 × 全部の部屋
   */
  allFacilities?: boolean;
}

export function parseWishes(text: string, cfg: FacilityConfig, today: string, opts: ParseOptions = {}): ParseResult {
  const result: ParseResult = { wishes: [], skipped: [], errors: [] };
  text.split(/\r?\n/).forEach((raw, idx) => {
    const line = idx + 1;
    // 「#」から後ろはメモ（suggest が書き出すファイルで使う）。「#」で始まる行は、申込まない候補として飛ばす（知らせない）
    const normalized = raw.normalize('NFKC').replace(/#.*$/, '');
    if (!normalized.trim()) return;
    const m = LINE_RE.exec(normalized);
    if (!m) {
      result.skipped.push({ line, text: raw.trim() });
      return;
    }
    const fail = (message: string) => result.errors.push({ line, text: raw.trim(), message });

    const month = Number(m[1]);
    const day = Number(m[2]);
    const start = hhmm(m[4], m[5]);
    const end = hhmm(m[6], m[7]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return fail(`日付が正しくありません: ${month}/${day}`);
    if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 23 || Number(m[7]) > 59 || minutes(start) >= minutes(end)) {
      return fail(`時刻が正しくありません: ${start}-${end}`);
    }

    const dated = inferDate(month, day, m[3], today);
    if (!dated.ok) return fail(dated.message);

    let facilities = cfg.facilities;
    if (!opts.allFacilities) {
      if (!m[8]) return fail('施設がありません。「@仲宿地域センターレク」のように書いてください（suggest では省けます）');
      const facility = findFacility(cfg, m[8]);
      if (!facility) return fail(`施設の呼び名が config/facilities.yaml にありません: ${m[8]}（候補: ${suggestFacilities(cfg, m[8]).join('、')}）`);
      facilities = [facility];
    }

    const slots = splitSlots(start, end, cfg.slots);
    if (!slots) {
      return fail(`時間帯がどの区分にも合いません: ${start}-${end}（区分: ${cfg.slots.map((s) => `${s.name} ${s.start}-${s.end}`).join('、')}）`);
    }
    for (const slot of slots) {
      for (const facility of facilities) {
        result.wishes.push({ date: dated.date, slot: slot.name, start: slot.start, end: slot.end, facility: facility.name, room: facility.room, sourceLine: line });
      }
    }
  });
  return result;
}
