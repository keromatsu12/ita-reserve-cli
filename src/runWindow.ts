import type { SiteConfig } from './config.ts';
import { addDays, clockString, isoDate, todayIn, weekdayOf } from './util.ts';

/**
 * このツールを動かしてよい時間（設定の runWindow）。サイトにつなぐ前に確かめ、外なら何もせずに止まる。
 * 決まりの背景は docs/design.md の「12. 法令と規約の確認」。
 */
export interface RunWindow {
  /** 動かしてよい時刻の始まり（HH:MM。この時刻を含む） */
  start: string;
  /** 動かしてよい時刻の終わり（HH:MM。この時刻を含まない。24:00 まで書ける） */
  end: string;
  /** true なら、土日・祝日（振替休日・国民の休日を含む）は動かさない */
  weekdaysOnly: boolean;
  /** 計算に入っていない休日（法律の改正など。YYYY-MM-DD） */
  extraHolidays: string[];
}

/** その月の n 番目の月曜日。 */
function nthMonday(y: number, m: number, n: number): string {
  const first = isoDate(y, m, 1);
  const offset = (8 - new Date(`${first}T00:00:00Z`).getUTCDay()) % 7; // 1 日から最初の月曜まで
  return addDays(first, offset + (n - 1) * 7);
}

/** 春分の日・秋分の日（1980〜2099 年の近似式）。 */
function equinoxDay(y: number, base: number): number {
  return Math.floor(base + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
}

/**
 * その年の国民の祝日（祝日法の 2022 年以降の決まり。振替休日・国民の休日を含む）。
 * 2020・2021 年のような、その年だけの移動は入っていない。法律が変わったら、設定の extraHolidays で足す。
 */
export function holidaysOf(y: number): Set<string> {
  const base = [
    isoDate(y, 1, 1), // 元日
    nthMonday(y, 1, 2), // 成人の日
    isoDate(y, 2, 11), // 建国記念の日
    isoDate(y, 2, 23), // 天皇誕生日
    isoDate(y, 3, equinoxDay(y, 20.8431)), // 春分の日
    isoDate(y, 4, 29), // 昭和の日
    isoDate(y, 5, 3), // 憲法記念日
    isoDate(y, 5, 4), // みどりの日
    isoDate(y, 5, 5), // こどもの日
    nthMonday(y, 7, 3), // 海の日
    isoDate(y, 8, 11), // 山の日
    nthMonday(y, 9, 3), // 敬老の日
    isoDate(y, 9, equinoxDay(y, 23.2488)), // 秋分の日
    nthMonday(y, 10, 2), // スポーツの日
    isoDate(y, 11, 3), // 文化の日
    isoDate(y, 11, 23), // 勤労感謝の日
  ];
  const days = new Set(base);
  // 国民の休日: 前日と翌日が祝日の日
  for (const d of base) {
    const next = addDays(d, 1);
    if (!days.has(next) && days.has(addDays(d, 2)) && weekdayOf(next) !== '日') days.add(next);
  }
  // 振替休日: 祝日が日曜なら、そのあとの最初の祝日でない日
  for (const d of base) {
    if (weekdayOf(d) !== '日') continue;
    let sub = addDays(d, 1);
    while (days.has(sub)) sub = addDays(sub, 1);
    days.add(sub);
  }
  return days;
}

export function isHoliday(date: string, extra: string[] = []): boolean {
  return extra.includes(date) || holidaysOf(Number(date.slice(0, 4))).has(date);
}

/**
 * その時刻（epoch ms）に動かしてよいか。よければ null、だめなら理由。
 * 日付と時刻は、サイトのタイムゾーンで見る。
 */
export function runWindowError(ms: number, w: RunWindow, timeZone: string): string | null {
  const date = todayIn(timeZone, new Date(ms));
  const time = clockString(ms, timeZone).slice(0, 5);
  const label = `${date}(${weekdayOf(date)}) ${time}`;
  if (w.weekdaysOnly) {
    if (['土', '日'].includes(weekdayOf(date))) return `${label} は土日です`;
    if (isHoliday(date, w.extraHolidays)) return `${label} は祝日です`;
  }
  if (time < w.start || time >= w.end) return `${label} は ${w.start}〜${w.end} の外です`;
  return null;
}

/** 設定の runWindow で、その時刻に動かしてよいか。 */
export function siteRunWindowError(ms: number, site: SiteConfig): string | null {
  return runWindowError(ms, site.runWindow, site.timezone);
}
