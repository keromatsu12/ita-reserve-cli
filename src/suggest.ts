import type { CheckResult } from './check.ts';
import { type FacilityConfig, facilityOfRoom, isHalfRoom } from './config.ts';
import type { Wish } from './parse.ts';
import { norm, weekdayOf } from './util.ts';

export interface SuggestFilter {
  /** 定員がこれより少ない部屋を除く（定員が分からない部屋は残す） */
  minCapacity?: number;
  /** 「半面」（第１・第２）の部屋だけにする（少人数で使うとき） */
  halfOnly?: boolean;
  /** 設定で鏡あり（mirror: true）の部屋だけにする。分からない部屋も除く。全面は、どちらかに鏡があればよい */
  mirrorOnly?: boolean;
  /** 全面で使う。「半面」の第１・第２は、両方を 1 つにまとめて出す（mergeFullRows） */
  full?: boolean;
}

/**
 * 表の行（tableRows）を、希望に書いた施設・全面・定員・半面・鏡で絞る。
 * - 「@施設」を書いた行の日付・時間帯は、書いた施設だけを残す（「半面」を選ぶと、書いていない第１・第２も表に出るため）。
 *   書かなかった行（openLines）の日付・時間帯は、表の全部の行を残す。
 * - 全面（full）のときは、第１・第２をまとめてから、定員・鏡で絞る（定員は 2 つを足したもの）。
 */
export function filterSuggestRows(rows: CheckResult[], wishes: Wish[], openLines: number[], cfg: FacilityConfig, filter: SuggestFilter = {}): CheckResult[] {
  const open = new Set(openLines);
  const wanted = rows.filter((row) => {
    const same = wishes.filter((w) => w.date === row.date && w.start === row.start && w.end === row.end);
    return same.some((w) => open.has(w.sourceLine) || norm(w.room) === norm(row.room));
  });
  return (filter.full ? mergeFullRows(wanted, cfg) : wanted).filter((row) => {
    if (filter.minCapacity !== undefined && row.capacity != null && row.capacity < filter.minCapacity) return false;
    if (filter.halfOnly && !isHalfRoom(row.room)) return false;
    if (filter.mirrorOnly && !hasMirror(cfg, row.room)) return false;
    return true;
  });
}

/**
 * 人数から探し方を決める。smallGroupMax 名までは「半面」（鏡ありを先に並べる）、それより多ければ全面。
 * どちらも、定員が人数より少ない部屋は除く。
 */
export function filterForPeople(people: number, smallGroupMax: number): SuggestFilter {
  return people <= smallGroupMax ? { halfOnly: true, minCapacity: people } : { full: true, minCapacity: people };
}

/** 鏡ありの部屋を先に並べる。鏡の有無が同じなら、もとの順（設定の順）のまま。 */
export function mirrorFirst(rows: CheckResult[], cfg: FacilityConfig): CheckResult[] {
  const rank = (row: CheckResult) => (hasMirror(cfg, row.room) ? 0 : 1);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

/** 全面（「 + 」でつないだ第１・第２）の部屋名を、1 部屋ずつに分ける */
const roomsOf = (room: string) => room.split(' + ');

/** 鏡があるか。全面なら、どちらかにあればよい（もう片方の鏡を使える） */
export function hasMirror(cfg: FacilityConfig, room: string): boolean {
  return roomsOf(room).some((r) => facilityOfRoom(cfg, r)?.mirror === true);
}

/**
 * 全面で使うとき用に、「半面」の第１・第２を 1 行にまとめる（room は「第１ + 第２」、定員は足したもの）。
 * 両方が「空き」のときだけ「空き」。片方でも埋まっていれば、埋まっている側の状態にする。
 * 半面でない部屋（仲宿など、もともと 1 部屋）は、そのまま残す。相方が表に無い半面は除く。
 */
export function mergeFullRows(rows: CheckResult[], cfg: FacilityConfig): CheckResult[] {
  const out: CheckResult[] = [];
  const used = new Set<CheckResult>();
  for (const row of rows) {
    if (used.has(row)) continue;
    if (!isHalfRoom(row.room)) {
      out.push(row);
      continue;
    }
    const f = facilityOfRoom(cfg, row.room);
    const mate = f && rows.find((r) => r !== row && !used.has(r) && r.date === row.date && r.start === row.start && isHalfRoom(r.room) && facilityOfRoom(cfg, r.room)?.selectRoom === f.selectRoom && facilityOfRoom(cfg, r.room) !== f);
    if (!mate) continue;
    used.add(row).add(mate);
    const notOpen = [row, mate].find((r) => r.status !== '空き');
    out.push({
      ...row,
      room: `${row.room} + ${mate.room}`,
      facility: `${row.facility} + ${mate.facility}`,
      status: notOpen ? notOpen.status : '空き',
      capacity: row.capacity != null && mate.capacity != null ? row.capacity + mate.capacity : null,
    });
  }
  return out;
}

/** 表示の名前に、鏡の有無を足す（設定に書いてある部屋だけ）。例: 板橋地域センター第1レクホール(80名・鏡あり) */
export function withMirrorLabels(rows: CheckResult[], cfg: FacilityConfig): CheckResult[] {
  return rows.map((row) => {
    if (row.room.includes(' + ')) return { ...row, facility: `${row.facility}（全面${hasMirror(cfg, row.room) ? '・鏡あり' : ''}）` };
    const mirror = facilityOfRoom(cfg, row.room)?.mirror;
    if (mirror == null) return row;
    const note = mirror ? '鏡あり' : '鏡なし';
    const facility = row.facility.endsWith(')') ? `${row.facility.slice(0, -1)}・${note})` : `${row.facility}(${note})`;
    return { ...row, facility };
  });
}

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

/** 照会の結果を、日付・時間帯ごとにまとめる。並びは日付・時間帯の順、部屋は渡した行の順（suggest では鏡ありが先）。 */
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
 * 呼び名は config/facilities.yaml の name。表の部屋名から引けない施設は、メモとして書く。
 */
export function wishFileOf(rows: CheckResult[], cfg: FacilityConfig, meta: WishFileMeta): string {
  // 全面の行（「第１ + 第２」）は、呼び名も「+」でつなぐ。そのまま book に渡すと、両方取れるときだけ申込む
  const nameOf = (room: string) => {
    const names = roomsOf(room).map((r) => facilityOfRoom(cfg, r)?.name);
    return names.every(Boolean) ? names.join(' + ') : undefined;
  };
  const mirrorRank = (room: string) => (hasMirror(cfg, room) ? 0 : 1);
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
    const when = `${m}/${d}(${weekdayOf(s.date)})${s.start}-${s.end}`;
    const open = rows.filter((r) => r.date === s.date && r.start === s.start && r.status === '空き');
    for (const row of open) {
      const name = nameOf(row.room);
      out.push(name ? `# ${when} @${name}  # ${row.facility}` : `# （設定に無い施設なので book に渡せない: ${row.facility}）`);
    }
    // どこか 1 つ取れればよいとき用。鏡ありを先に、定員の大きい順に「/」で並べる（左から順に試して、取れた 1 つだけを申込む）
    const names = [...open]
      .sort((a, b) => mirrorRank(a.room) - mirrorRank(b.room) || (b.capacity ?? 0) - (a.capacity ?? 0))
      .map((r) => nameOf(r.room))
      .filter((n): n is string => !!n);
    if (names.length > 1) out.push(`# ${when} @${names.join(' / ')}  # どれか 1 つ（鏡ありが先、定員の大きい順）`);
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
