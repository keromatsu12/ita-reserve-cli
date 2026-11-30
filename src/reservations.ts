import { hhmm, isoDate, norm } from './util.ts';

/** 予約一覧照会の 1 行。 */
export interface ReservationRow {
  date: string;
  start: string;
  end: string;
  /** 「利用会館 利用施設」の文字 */
  facility: string;
  /** 承認待ち（仮予約）／未入金／入金済み など、画面の文字 */
  status: string;
  /** 受付場所（WEB・窓口） */
  place: string;
  fee: string;
}

/**
 * ブラウザ内で動かす、予約一覧の行の読み取り（行の見える文字だけ）。文字列で渡す理由は calendar.ts と同じ。
 * 行は <tr onclick="oneClickSubmit('txtApplyUniqKey',…)">。script の中の文字を拾わないよう、innerText を使う。
 */
export const EXTRACT_RESERVATION_ROWS_JS = String.raw`[...document.querySelectorAll('tr[onclick*="txtApplyUniqKey"]')]
  .map((tr) => (tr.innerText || '').replace(/\s+/g, ' ').trim())`;

/** 行の文字を読む。例: 2026年12月8日（火） 18:00 ～ 21:30 地域センター 富士見地域センターレクホール（１２０名） ダンス … 未入金 3,100円 WEB */
export function parseReservationRow(text: string): ReservationRow | null {
  const t = text.normalize('NFKC');
  const d = /(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/.exec(t);
  const tm = /(\d{1,2}):(\d{2})\s*[～~〜-]\s*(\d{1,2}):(\d{2})/.exec(t);
  if (!d || !tm) return null;
  const status = /(承認待ち|未入金|入金済み)/.exec(t);
  const fee = /([\d,]+円)/.exec(t);
  const place = /(WEB|窓口)\s*$/.exec(t);
  const facility = t.slice(tm.index + tm[0].length, status ? status.index : undefined).trim();
  return {
    date: isoDate(Number(d[1]), Number(d[2]), Number(d[3])),
    start: hhmm(tm[1], tm[2]),
    end: hhmm(tm[3], tm[4]),
    facility,
    status: status?.[1] ?? '',
    place: place?.[1] ?? '',
    fee: fee?.[1] ?? '',
  };
}

/** 一覧の行が、その部屋・日付・時間帯か（部屋名は、定員の表記の違いを無視して含むかで見る）。 */
export function matchesSlot(row: ReservationRow, slot: { room: string; date: string; start: string; end: string }): boolean {
  const room = norm(slot.room);
  return row.date === slot.date && row.start === slot.start && row.end === slot.end && norm(row.facility).includes(room);
}
