// 小さな道具。日付は 'YYYY-MM-DD'、時刻は 'HH:MM' の文字列で扱う。

export const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;

/** NFKC にして空白を除く。全角・半角の違いと空白の違いを無視して名前を比べるため。 */
export function norm(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, '');
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 時刻を 'HH:MM' にそろえる（9:00 → 09:00）。 */
export function hhmm(h: number | string, m: number | string): string {
  return `${pad2(Number(h))}:${pad2(Number(m))}`;
}

export function isoDate(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function weekdayOf(iso: string): (typeof WEEKDAYS)[number] {
  return WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()];
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 指定のタイムゾーンでの今日。 */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 表示の幅（全角は 2）。表の桁をそろえるため。 */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/.test(ch) ? 2 : 1;
  return w;
}

export function formatTable(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(displayWidth(h), ...rows.map((r) => displayWidth(r[i] ?? ''))));
  const line = (cells: string[]) => cells.map((c, i) => c + ' '.repeat(widths[i] - displayWidth(c))).join('  ').trimEnd();
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

/** 中央値（空なら 0）。 */
export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** 指定のタイムゾーンの「その日のその時刻」が、エポックミリ秒でいつか。 */
export function epochInZone(date: string, time: string, timeZone: string): number {
  const [h, m] = time.split(':').map(Number);
  const [y, mo, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, m, 0);
  // その時刻にタイムゾーンが UTC から何分ずれているかを、Intl で求めて引く（夏時間のある地域でも合う）
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asZone = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return guess - (asZone - guess);
}

/** `--at` の時刻（H:MM / HH:MM）を 'HH:MM' にする。読めなければ null。 */
export function parseAtTime(s: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.normalize('NFKC').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return hhmm(m[1], m[2]);
}

/** 時刻（epoch ms）になるまで待つ。now は差し替えられる（テスト用）。サイトへは何もしない。 */
export async function sleepUntil(targetMs: number, now: () => number = Date.now): Promise<void> {
  for (;;) {
    const left = targetMs - now();
    if (left <= 0) return;
    await sleep(Math.min(left, 1000));
  }
}

/** ミリ秒の epoch を、タイムゾーンの HH:MM:SS.mmm にする（ログ用）。 */
export function clockString(ms: number, timeZone: string): string {
  const t = new Intl.DateTimeFormat('sv-SE', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(ms));
  return `${t}.${String(((ms % 1000) + 1000) % 1000).padStart(3, '0')}`;
}
