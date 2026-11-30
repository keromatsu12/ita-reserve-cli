import { roomNameOf } from './calendar.ts';
import { hhmm, norm } from './util.ts';

/** 料金確認の画面（ShinseiEntry.cgi）から取り出した、解釈する前の中身。 */
export interface RawConfirm {
  /** 料金の表の各行。rowspan で結合された欄（施設名・日付）は、行ごとに展開してある */
  rows: { facility: string; date: string; time: string; fee: string; extra: string }[];
  /** 「合計金額（税込み）」の行の、施設料金と付帯・照明料金 */
  total: { fee: string; extra: string } | null;
  /** 「予約申込内容」の表（見出し → 値。入力欄は value） */
  fields: Record<string, string>;
  buttons?: ConfirmButtons;
}

/** 画面で申込を確定するボタンがあるか、付帯予約のボタンがあるか（読むだけ。押さない） */
export interface ConfirmButtons { confirm: boolean; futai: boolean; terms: boolean }

/**
 * ブラウザ内で動かす、料金確認の読み取り。文字列で渡す理由は calendar.ts の EXTRACT_CALENDAR_JS と同じ。
 * 日付の欄は、同じ日に複数の区分を選ぶと rowspan で結合されるので、結合を展開して行ごとの値にする。
 */
export const EXTRACT_CONFIRM_JS = String.raw`(() => {
  const text = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
  const priceTable = document.querySelector('table[summary*="予約対象施設"]');
  if (!priceTable) return null;
  const rows = [];
  let total = null;
  const carry = [];
  for (const tr of priceTable.rows) {
    if (tr.querySelector('th[scope=col]')) continue;
    if (tr.querySelector('th[colspan]')) {
      const tds = [...tr.querySelectorAll('td')].map(text);
      total = { fee: tds[0] || '', extra: tds[1] || '' };
      continue;
    }
    const line = [];
    let ci = 0;
    const fill = () => { while (carry[ci] && carry[ci].left > 0) { line[ci] = carry[ci].text; carry[ci].left--; ci++; } };
    for (const td of tr.children) {
      fill();
      const span = Number(td.getAttribute('rowspan') || 1);
      line[ci] = text(td);
      carry[ci] = span > 1 ? { text: line[ci], left: span - 1 } : null;
      ci++;
    }
    fill();
    rows.push({ facility: line[0] || '', date: line[1] || '', time: line[2] || '', fee: line[3] || '', extra: line[4] || '' });
  }
  const fields = {};
  const infoTable = document.querySelector('table[summary*="申込入力内容"]');
  if (infoTable) {
    for (const tr of infoTable.rows) {
      const th = tr.querySelector('th');
      const td = tr.querySelector('td');
      if (!th || !td) continue;
      const input = td.querySelector('input[type=text]');
      fields[text(th)] = input ? input.value : text(td);
    }
  }
  const alts = [...document.querySelectorAll('img')].map((i) => i.alt);
  return { rows, total, fields, buttons: { confirm: alts.includes('確定ボタン'), futai: alts.includes('付帯予約ボタン'), terms: !!document.getElementById('chkRiyoKiyaku') } };
})()`;

/** 突き合わせる希望（選べたマス）と、入れた申込内容。 */
export interface ExpectedConfirm {
  slots: { room: string; date: string; start: string; end: string }[];
  fields: { purpose: string; content: string; genre: string; attendees: number };
  /** 合計金額（施設料金＋付帯・照明料金）の上限（円）。指定が無ければ見ない */
  maxTotal?: number;
}

export interface ConfirmCheck {
  item: string;
  expected: string;
  actual: string;
  ok: boolean;
}

export function parseYen(s: string): number | null {
  const m = /^\s*([\d,]+)\s*円\s*$/.exec(s.normalize('NFKC'));
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

/** 「12月8日」→ [12, 8] */
function monthDay(s: string): [number, number] | null {
  const m = /(\d{1,2})月\s*(\d{1,2})日/.exec(s.normalize('NFKC'));
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function times(s: string): [string, string] | null {
  const t = [...s.normalize('NFKC').matchAll(/(\d{1,2}):(\d{2})/g)].map((x) => hhmm(x[1], x[2]));
  return t.length === 2 ? [t[0], t[1]] : null;
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')}円`;

/**
 * 料金確認の画面と、希望を 1 件ずつ突き合わせる。1 つでも ok が false なら、確定してはいけない。
 * 確かめること: 希望の日付・時間帯・部屋が、画面の行にあること／画面に希望にない行が無いこと／金額が読めて、
 * 付帯・照明料金が 0 円で、合計が行の合計と合うこと（maxTotal があれば上限以内）／申込内容が入れた値と同じこと。
 * 画面に年は出ないので、日付は月日で比べる。
 */
export function compareConfirm(raw: RawConfirm | null, expected: ExpectedConfirm): { checks: ConfirmCheck[]; ok: boolean } {
  const checks: ConfirmCheck[] = [];
  const add = (item: string, exp: string, act: string, ok: boolean) => checks.push({ item, expected: exp, actual: act, ok });

  if (!raw) {
    add('料金の表', '読める', '表が見つからない', false);
    return { checks, ok: false };
  }

  const used = new Set<number>();
  for (const s of expected.slots) {
    const [, mm, dd] = s.date.split('-').map(Number);
    const label = `${s.date.slice(5).replace('-', '/')} ${s.start}-${s.end} ${s.room}`;
    const idx = raw.rows.findIndex((r, i) => {
      if (used.has(i)) return false;
      const md = monthDay(r.date);
      const t = times(r.time);
      return roomNameOf(r.facility) === norm(s.room) && md !== null && md[0] === mm && md[1] === dd && t !== null && t[0] === s.start && t[1] === s.end;
    });
    if (idx === -1) {
      add('枠', label, '画面に無い', false);
    } else {
      used.add(idx);
      const r = raw.rows[idx];
      add('枠', label, `${roomNameOf(r.facility)} ${r.date} ${r.time}`, true);
    }
  }
  raw.rows.forEach((r, i) => {
    if (!used.has(i)) add('枠', '（希望にない）', `${roomNameOf(r.facility)} ${r.date} ${r.time}`, false);
  });

  // 金額
  let sumFee = 0;
  let sumExtra = 0;
  let readable = true;
  for (const r of raw.rows) {
    const fee = parseYen(r.fee);
    const extra = parseYen(r.extra);
    if (fee === null || extra === null) readable = false;
    else {
      sumFee += fee;
      sumExtra += extra;
      if (extra !== 0) add('付帯・照明料金', '0円', `${r.date} ${r.time}: ${r.extra}`, false);
    }
  }
  const totalFee = raw.total ? parseYen(raw.total.fee) : null;
  const totalExtra = raw.total ? parseYen(raw.total.extra) : null;
  if (!readable || totalFee === null || totalExtra === null) {
    add('金額', '円の金額が読める', '読めない金額がある', false);
  } else {
    add('合計（施設料金）', yen(sumFee), yen(totalFee), sumFee === totalFee);
    add('合計（付帯・照明）', yen(sumExtra), yen(totalExtra), sumExtra === totalExtra);
    if (expected.maxTotal !== undefined) {
      add('合計金額の上限', `${yen(expected.maxTotal)}以内`, yen(totalFee + totalExtra), totalFee + totalExtra <= expected.maxTotal);
    }
  }

  // 申込内容
  const f = raw.fields;
  const same = (a: string, b: string) => norm(a) === norm(b);
  add('行事名称', expected.fields.purpose, f['行事名称'] ?? '（なし）', same(f['行事名称'] ?? '', expected.fields.purpose));
  add('行事内容', expected.fields.content || '（空）', f['行事内容'] || '（空）', same(f['行事内容'] ?? '', expected.fields.content));
  if (expected.fields.genre) add('ジャンル', expected.fields.genre, f['ジャンル'] ?? '（なし）', same(f['ジャンル'] ?? '', expected.fields.genre));
  const attendees = (f['入場者数'] ?? '').replace(/[^\d]/g, '');
  add('入場者数', `${expected.fields.attendees}人`, attendees ? `${attendees}人` : '（なし）', Number(attendees) === expected.fields.attendees);

  return { checks, ok: checks.every((c) => c.ok) };
}
