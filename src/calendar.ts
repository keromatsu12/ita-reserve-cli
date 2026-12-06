import { addDays, hhmm, isoDate, norm } from './util.ts';

/** ブラウザ内で表から取り出した、解釈する前の中身。 */
export interface RawCalendar {
  /** 見出しの日付の列。month・day は「2月1日」から。label は曜日の画像の alt（月曜日…・祝日） */
  days: { month: number; day: number; label: string }[];
  facilities: { name: string; slots: { time: string; cells: (string | null)[] }[] }[];
}

/**
 * 空き: 「空いています」。ログイン後の画面では、ウェブで申込める空き（input type=image）。ゲストの画面では、申込めるとは限らない。
 * 申込対象外: ログイン後の画面にだけ出る、空いているがウェブからは申込めないマス。
 */
export type CellStatus = '空き' | '予約済み' | '申込対象外' | `不明(${string})`;

export const ALT_WEB_NOT_ALLOWED = '空いていますがウェブサイトからの予約申込対象外です';

/** カレンダーの 1 マス。alt が null なら、マスに画像が無い。 */
export function statusOf(alt: string | null | undefined): CellStatus {
  if (alt === '空いています') return '空き';
  if (alt === '予約済みです') return '予約済み';
  if (alt === ALT_WEB_NOT_ALLOWED) return '申込対象外';
  // 抽選中・受付期間外・休館など、知らない alt は推測で決めない
  return `不明(${alt ?? 'altなし'})`;
}

/** 定員の書き方は 2 通りある: 「…レクホール（１２０名）」と「…レクホール １７０名」（括弧なし）。 */
const CAPACITY_RE = /\(?(\d+)名\)?$/;

/** 「富士見地域センターレクホール（１２０名）」「仲町地域センター第１レクホール １７０名」→ 定員を除いた部屋名 */
export function roomNameOf(facilityCell: string): string {
  return norm(facilityCell).replace(CAPACITY_RE, '');
}

/** 施設名のセルの定員（書いていなければ null）。 */
export function capacityOf(facilityCell: string): number | null {
  const m = CAPACITY_RE.exec(norm(facilityCell));
  return m ? Number(m[1]) : null;
}

export function slotKey(room: string, date: string, start: string, end: string): string {
  return `${norm(room)}|${date}|${start}-${end}`;
}

export interface CellPosition { facility: number; slot: number; col: number }

export interface Calendar {
  /** slotKey → マスの alt（画像が無いマスは null） */
  cells: Map<string, string | null>;
  /** slotKey → 表の中の位置（施設の何番目・時間帯の何行目・日付の何列目）。マスを押すときに使う */
  positions: Map<string, CellPosition>;
  /** 表に出ていた部屋名 */
  rooms: string[];
  /** 部屋名 → 定員（書いていなければ null） */
  capacities: Map<string, number | null>;
  /** 表が読んだ日付の範囲 */
  from: string;
  to: string;
}

/**
 * 生の表を、部屋・日付・時間帯で引ける形にする。
 * 見出しに年は無いので、表示開始日の年から数え、月が戻ったら翌年にする。
 * 見出しの最初の日が表示開始日と違えば、画面が想定と違うので止める。
 */
export function interpretCalendar(raw: RawCalendar, startDate: string): Calendar {
  if (!raw.days.length) throw new Error('カレンダーの日付の列が見つかりません');
  const dates: string[] = [];
  let year = Number(startDate.slice(0, 4));
  let prevMonth = raw.days[0].month;
  for (const d of raw.days) {
    if (d.month < prevMonth) year++;
    prevMonth = d.month;
    dates.push(isoDate(year, d.month, d.day));
  }
  if (dates[0] !== startDate) throw new Error(`カレンダーの最初の日が ${dates[0]} でした（表示開始日は ${startDate}）`);
  dates.forEach((d, i) => {
    if (d !== addDays(startDate, i)) throw new Error(`カレンダーの日付が連続していません: ${i + 1}列目 ${d}`);
  });

  const cells = new Map<string, string | null>();
  const positions = new Map<string, CellPosition>();
  const rooms: string[] = [];
  const capacities = new Map<string, number | null>();
  for (const [fi, fac] of raw.facilities.entries()) {
    const room = roomNameOf(fac.name);
    rooms.push(room);
    capacities.set(room, capacityOf(fac.name));
    for (const [si, slot] of fac.slots.entries()) {
      const times = [...slot.time.normalize('NFKC').matchAll(/(\d{1,2}):(\d{2})/g)].map((t) => hhmm(t[1], t[2]));
      if (times.length !== 2) throw new Error(`時間帯の行を読めません: ${slot.time}`);
      if (slot.cells.length !== dates.length) throw new Error(`${room} ${slot.time} のマスが ${slot.cells.length} 個です（日付は ${dates.length} 列）`);
      slot.cells.forEach((alt, i) => {
        const key = slotKey(room, dates[i], times[0], times[1]);
        cells.set(key, alt);
        positions.set(key, { facility: fi, slot: si, col: i });
      });
    }
  }
  return { cells, positions, rooms, capacities, from: dates[0], to: dates[dates.length - 1] };
}

/** 希望の 1 マスの、表の中の位置。表に無ければ null。 */
export function positionOf(cal: Calendar, room: string, date: string, start: string, end: string): CellPosition | null {
  return cal.positions.get(slotKey(room, date, start, end)) ?? null;
}

/** 希望の 1 マスの結果。表に部屋・日付・時間帯が無ければ「不明(表に無い)」。 */
export function lookup(cal: Calendar, room: string, date: string, start: string, end: string): CellStatus {
  const key = slotKey(room, date, start, end);
  return cal.cells.has(key) ? statusOf(cal.cells.get(key)) : '不明(表に無い)';
}

/**
 * ブラウザ内で動かす、表の読み取り。tsx / vitest が関数に補助コードを足すと、ブラウザ側で動かなくなるので、文字列で渡す。
 * 表は「日付の見出し（p.day）を持つ table」。施設名は td.facmds、時間帯の行は td.facmdstime とマスの td。
 */
export const EXTRACT_CALENDAR_JS = String.raw`(() => {
  const text = (e) => (e.textContent || '').replace(/\s+/g, ' ').trim();
  const firstDay = document.querySelector('p.day');
  if (!firstDay) return null;
  const table = firstDay.closest('table');
  const days = [];
  const facilities = [];
  let current = null;
  for (const tr of table.rows) {
    const heads = [...tr.querySelectorAll('p.day')];
    if (heads.length) {
      if (days.length) continue; // 日付の見出しは施設ごとに繰り返される。最初の 1 行だけ読む
      for (const p of heads) {
        const m = /(\d+)月\s*(\d+)日/.exec(text(p));
        days.push({ month: Number(m[1]), day: Number(m[2]), label: [...p.querySelectorAll('img')].map((i) => i.alt).join(',') });
      }
      continue;
    }
    const name = tr.querySelector('td.facmds');
    if (name) { current = { name: text(name), slots: [] }; facilities.push(current); }
    const time = tr.querySelector('td.facmdstime');
    if (time && current) {
      const cells = [...tr.querySelectorAll('td')].filter((c) => c !== time && !c.classList.contains('facmds'))
        .map((c) => { const img = c.querySelector('img, input[type=image]'); return img ? img.alt : null; });
      current.slots.push({ time: text(time), cells });
    }
  }
  return { days, facilities };
})()`;
