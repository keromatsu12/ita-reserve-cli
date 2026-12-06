import type { CheckResult } from './check.ts';
import type { FacilityConfig } from './config.ts';
import { norm, weekdayOf } from './util.ts';

/** 1 つの日・時間帯について、部屋を状態ごとに分けたもの。 */
export interface SlotSuggestion {
  date: string;
  slot: string;
  start: string;
  end: string;
  /** いまウェブで申込める（ログインで読んだとき）。ゲストで読んだときは「空いて見える」 */
  open: string[];
  /** 空いているが、ウェブからは申込めない（窓口・電話なら取れるかもしれない） */
  notWeb: string[];
  /** 埋まっている部屋の数 */
  taken: number;
  /** 読めなかった部屋（不明(…)）と理由 */
  unknown: { facility: string; status: string }[];
}

/** 照会の結果を、日付・時間帯ごとにまとめる。並びは日付・時間帯の順、部屋は設定の順。 */
export function summarize(results: CheckResult[]): SlotSuggestion[] {
  const map = new Map<string, SlotSuggestion>();
  for (const r of results) {
    const key = `${r.date}|${r.start}`;
    let s = map.get(key);
    if (!s) {
      s = { date: r.date, slot: r.slot, start: r.start, end: r.end, open: [], notWeb: [], taken: 0, unknown: [] };
      map.set(key, s);
    }
    if (r.status === '空き') s.open.push(r.facility);
    else if (r.status === '申込対象外') s.notWeb.push(r.facility);
    else if (r.status === '予約済み') s.taken++;
    else s.unknown.push({ facility: r.facility, status: r.status });
  }
  return [...map.values()].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
}

export interface WishFileMeta {
  /** 照会した時刻（表示用） */
  checkedAt: string;
  loggedIn: boolean;
  /** このファイルのパス（book のコマンドの例に入れる） */
  path: string;
}

/**
 * 取れそうな枠を、book にそのまま渡せる希望のファイルにする。
 * 行は全部「#」で止めておき、申込みたい行だけ「#」を外して使う（渡しただけでは何も申込まない）。
 * 呼び名は config/facilities.yaml の name。表の部屋名から引けないホールは、メモとして書く。
 */
export function wishFileOf(rows: CheckResult[], cfg: FacilityConfig, meta: WishFileMeta): string {
  const nameOf = (room: string) => cfg.facilities.find((f) => norm(f.room) === norm(room))?.name;
  const out = [
    `# suggest の結果（${meta.checkedAt} に${meta.loggedIn ? 'ログインして' : 'ゲストで'}照会）`,
    meta.loggedIn ? '# 「取れそう」＝その時点でウェブから申込めた枠。' : '# ゲストの「空いて見える」は、ウェブで申込めるとは限らない。',
    '# 申込みたい行だけ、先頭の「# 」を消す。そのあと、まず --submit なしで料金確認まで進めて確かめる:',
    `#   npm start -- book ${meta.path}`,
    '',
  ];
  for (const s of summarize(rows)) {
    if (!s.open.length) continue;
    const [, m, d] = s.date.split('-').map(Number);
    out.push(`# ── ${m}/${d}(${weekdayOf(s.date)}) ${s.slot} ${s.start}-${s.end}`);
    for (const row of rows.filter((r) => r.date === s.date && r.start === s.start && r.status === '空き')) {
      const name = nameOf(row.room);
      const when = `${m}/${d}(${weekdayOf(s.date)})${s.start}-${s.end}`;
      out.push(name ? `# ${when} @${name}  # ${row.facility}` : `# （設定に無いホールなので book に渡せない: ${row.facility}）`);
    }
    out.push('');
  }
  if (out.length === 5) out.push('# 取れそうな枠はありませんでした。');
  return `${out.join('\n').trimEnd()}\n`;
}

/** まとめを、人が読む文にする。loggedIn でなければ「空き」は申込めるとは限らないと書き添える。 */
export function formatSuggestions(list: SlotSuggestion[], loggedIn: boolean): string {
  const out: string[] = [];
  for (const s of list) {
    out.push(`■ ${s.date}(${weekdayOf(s.date)}) ${s.slot} ${s.start}-${s.end}`);
    if (s.open.length) out.push(`  ${loggedIn ? '取れそう' : '空いて見える'}（${s.open.length}）: ${s.open.join('、')}`);
    else out.push(`  ${loggedIn ? '取れそう' : '空いて見える'}: なし`);
    if (s.notWeb.length) out.push(`  空いているがウェブ不可（${s.notWeb.length}）: ${s.notWeb.join('、')}`);
    out.push(`  埋まり: ${s.taken} 部屋`);
    for (const u of s.unknown) out.push(`  読めず: ${u.facility} … ${u.status}`);
    out.push('');
  }
  return out.join('\n').trimEnd();
}
