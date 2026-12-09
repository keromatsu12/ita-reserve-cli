import { type Facility, type FacilityConfig, type Slot, findFacility, suggestFacilities } from './config.ts';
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
  /**
   * どの希望に入るか（行 × 時間帯の区分）。同じ request の枠は、choice の小さい順に試して、取れた 1 つだけを申込む。
   * 例: 「@板橋第1 / 志村第2」の夜間は、板橋第1 が choice 0、志村第2 が choice 1。
   */
  request: string;
  /** 第何希望か（0 が第 1 希望）。同じ request・同じ choice の枠（「+」でまとめたもの）は、全部取れるときだけ申込む */
  choice: number;
}

export interface ParseResult {
  wishes: Wish[];
  /** 枠として読めなかった行（何行目か・中身） */
  skipped: { line: number; text: string }[];
  /** 枠として読めたが、受けられない行（曜日の不一致・知らない施設・区分に合わない時間など） */
  errors: { line: number; text: string; message: string }[];
  /** suggest で「@施設」を書かなかった行（設定の全部の部屋に広げた行）。書いた行は、その施設だけを出す */
  openLines: number[];
}

// NFKC にしたあとの 1 行。全角の数字・コロン・＠・括弧・／・＋は NFKC で半角になる。
// 例: 2/11(木・祝)18:00-21:30 @仲宿地域センターレク
//     2/20(土)夜 @板橋第1 + 板橋第2 / 志村第2   （時刻の代わりに言葉。「/」で第 2 希望、「+」で一緒に取る）
const SEP = '[-\\u2010-\\u2015\\u2212\\u301c~\\u30fc]'; // - ‐ ‑ ‒ – — ― − 〜 ~ ー
const LINE_RE = new RegExp(
  `^\\s*(\\d{1,2})/(\\d{1,2})\\s*\\(\\s*([${WEEKDAYS.join('')}])[^)]*\\)\\s*` +
    `(?:(\\d{1,2}):(\\d{2})\\s*${SEP}\\s*(\\d{1,2}):(\\d{2})|([^\\s@\\d][^\\s@]*))\\s*(?:@\\s*(.+?))?\\s*$`,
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

/**
 * 時刻の代わりに書いた言葉を、区分にする。区分の名前（午前・午後・夜間）と、設定の slotWords（昼・夜 など）が使える。
 * 「・」「、」でつなげる（例: 午後・夜間）。並びは区分の順。知らない言葉があれば null。
 */
export function slotsOfWord(word: string, cfg: FacilityConfig): Slot[] | null {
  const names = new Set<string>();
  for (const part of word.split(/[・、,]/).map((p) => p.trim()).filter(Boolean)) {
    if (cfg.slots.some((s) => s.name === part)) names.add(part);
    else if (cfg.slotWords[part]) for (const n of cfg.slotWords[part]) names.add(n);
    else return null;
  }
  const slots = cfg.slots.filter((s) => names.has(s.name));
  return slots.length ? slots : null;
}

/** 「@」のあとを、希望の順（「/」で区切る）× 一緒に取る部屋（「+」で区切る）に分ける。 */
export function splitChoices(text: string): string[][] {
  return text.split('/').map((c) => c.split('+').map((n) => n.trim()));
}

export interface ParseOptions {
  /**
   * 提案（suggest）用。「@施設」を省いた行は、設定の全部の部屋に広げる。書いた行は、その施設（「/」「+」で並べたもの全部）だけにする。
   * 例: 2/6(土)昼 → 午前・午後 × 全部の部屋
   */
  suggest?: boolean;
}

export function parseWishes(text: string, cfg: FacilityConfig, today: string, opts: ParseOptions = {}): ParseResult {
  const result: ParseResult = { wishes: [], skipped: [], errors: [], openLines: [] };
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
    if (month < 1 || month > 12 || day < 1 || day > 31) return fail(`日付が正しくありません: ${month}/${day}`);

    let slots: Slot[] | null;
    if (m[8] !== undefined) {
      slots = slotsOfWord(m[8], cfg);
      if (!slots) {
        const words = [...cfg.slots.map((s) => s.name), ...Object.keys(cfg.slotWords)];
        return fail(`時間帯の言葉が分かりません: ${m[8]}（使える言葉: ${words.join('・')}。または 18:00-21:30 のように時刻で書く）`);
      }
    } else {
      const start = hhmm(m[4], m[5]);
      const end = hhmm(m[6], m[7]);
      if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 23 || Number(m[7]) > 59 || minutes(start) >= minutes(end)) {
        return fail(`時刻が正しくありません: ${start}-${end}`);
      }
      slots = splitSlots(start, end, cfg.slots);
      if (!slots) {
        return fail(`時間帯がどの区分にも合いません: ${start}-${end}（区分: ${cfg.slots.map((s) => `${s.name} ${s.start}-${s.end}`).join('、')}）`);
      }
    }

    const dated = inferDate(month, day, m[3], today);
    if (!dated.ok) return fail(dated.message);

    // 希望の順（choices）× 一緒に取る部屋。suggest で「@」が無ければ、全部の部屋を 1 つずつ
    let choices: Facility[][];
    if (m[9] === undefined) {
      if (!opts.suggest) return fail('施設がありません。「@仲宿地域センターレク」のように書いてください（suggest では省けます）');
      result.openLines.push(line);
      choices = cfg.facilities.map((f) => [f]);
    } else {
      const names = splitChoices(m[9]);
      if (names.some((c) => c.some((n) => !n))) return fail(`「/」「+」の前後に施設がありません: ${m[9]}`);
      choices = [];
      for (const c of names) {
        const members: Facility[] = [];
        for (const n of c) {
          const f = findFacility(cfg, n);
          if (!f) return fail(`施設の呼び名が config/facilities.yaml にありません: ${n}（候補: ${suggestFacilities(cfg, n).join('、')}）`);
          if (!members.includes(f)) members.push(f);
        }
        // 一緒に取る部屋は、1 回の申込に入れる。カレンダーで一緒に選べるのは、部屋選択で同じ部屋（「半面」の第１・第２）だけ
        if (!opts.suggest && new Set(members.map((f) => `${f.type}|${f.place}|${f.selectRoom}`)).size > 1) {
          return fail(`「+」でまとめられるのは、部屋選択で同じ部屋（「半面」の第１・第２など）だけです: ${c.join(' + ')}`);
        }
        choices.push(members);
      }
      if (opts.suggest) {
        // 提案では、並べた施設を全部照会する（順やまとめ方は使わない）
        const all = [...new Set(choices.flat())];
        choices = all.map((f) => [f]);
      }
    }

    for (const slot of slots) {
      const request = `${line}|${slot.name}`;
      choices.forEach((members, choice) => {
        for (const facility of members) {
          result.wishes.push({ date: dated.date, slot: slot.name, start: slot.start, end: slot.end, facility: facility.name, room: facility.room, sourceLine: line, request, choice });
        }
      });
    }
  });
  return result;
}
