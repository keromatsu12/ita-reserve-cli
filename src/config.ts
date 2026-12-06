import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { RunWindow } from './runWindow.ts';
import { norm } from './util.ts';

export interface Slot { name: string; start: string; end: string }
export interface Facility {
  /** LINE での呼び名（正式） */
  name: string;
  aliases: string[];
  /** サイトの「種類」「場所」「部屋名」の表示文字 */
  type: string;
  place: string;
  /** カレンダー・料金確認・予約一覧での部屋名 */
  room: string;
  /**
   * 部屋選択の画面での名前。room と違うときだけ設定に書く（省けば room）。
   * 「半面」の部屋は、選ぶとカレンダーに第１・第２の 2 つのホールが出るので、2 つの room が同じ selectRoom を持つ。
   */
  selectRoom: string;
}
export interface FacilityConfig { slots: Slot[]; facilities: Facility[] }
/** 申込入力（行事名称・行事内容・ジャンル・入場者数）に入れる値。 */
export interface ApplicationConfig {
  /** 行事名称（サイトの選択肢の表示文字。例: ダンス） */
  purpose: string;
  /** 行事内容（全角 20 文字まで。空でもよい） */
  content: string;
  /** ジャンル（選択肢の表示文字）。空なら画面の初期値のまま */
  genre: string;
  /** 入場者数。null なら、book の --attendees で指定する */
  attendees: number | null;
  /** 音の調整（第１・第２に分かれるホールだけにある欄）。選択肢の文字の一部。空なら、欄が出たら止まる */
  sound: string;
}
export interface SiteConfig {
  baseUrl: string;
  timezone: string;
  pauseMs: [number, number];
  maxRetries: number;
  /** 1 回の照会で、カレンダーに並べる部屋の数の上限。超えたら分けて照会する */
  maxRoomsPerView: number;
  application: ApplicationConfig;
  /** book --at の待ち方 */
  at: { loginLeadMinutes: number; sessionSafeMinutes: number };
  /** 区が変えることのある予約のルール */
  rules: { provisionalPaymentBusinessDays: number };
  /** このツールを動かしてよい時間。外ならサイトにつながない */
  runWindow: RunWindow;
}

export const fromRoot =(rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`設定が正しくありません: ${what} が文字列ではありません`);
  return v.trim();
}

function positiveInt(v: unknown, what: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`設定が正しくありません: ${what} は 1 以上の整数`);
  return n;
}

/** 設定の中身を確かめて形にする。テストのため、ファイルを読む処理と分けてある。 */
export function parseFacilityConfig(raw: unknown): FacilityConfig {
  const obj = (raw ?? {}) as Record<string, unknown>;
  if (!Array.isArray(obj.slots) || !obj.slots.length) throw new Error('設定が正しくありません: slots（時間帯の区分）がありません');
  if (!Array.isArray(obj.facilities)) throw new Error('設定が正しくありません: facilities がありません');
  const slots = obj.slots.map((s: Record<string, unknown>, i: number) => {
    const slot = { name: str(s.name, `slots[${i}].name`), start: str(s.start, `slots[${i}].start`), end: str(s.end, `slots[${i}].end`) };
    for (const t of [slot.start, slot.end]) if (!/^\d{2}:\d{2}$/.test(t)) throw new Error(`設定が正しくありません: slots[${i}] の時刻 "${t}" は HH:MM の形で書いてください`);
    return slot;
  });
  const facilities = obj.facilities.map((f: Record<string, unknown>, i: number) => ({
    name: str(f.name, `facilities[${i}].name`),
    aliases: Array.isArray(f.aliases) ? f.aliases.map((a) => str(a, `facilities[${i}].aliases`)) : [],
    type: str(f.type, `facilities[${i}].type`),
    place: str(f.place, `facilities[${i}].place`),
    room: str(f.room, `facilities[${i}].room`),
    selectRoom: f.selectRoom == null ? str(f.room, `facilities[${i}].room`) : str(f.selectRoom, `facilities[${i}].selectRoom`),
  }));
  return { slots, facilities };
}

export function loadFacilityConfig(file = fromRoot('config/facilities.yaml')): FacilityConfig {
  return parseFacilityConfig(parseYaml(fs.readFileSync(file, 'utf8')));
}

/** 設定のファイルは、環境変数 ITA_SITE_CONFIG で差し替えられる（テスト用）。 */
export function loadSiteConfig(file = process.env.ITA_SITE_CONFIG || fromRoot('config/site.yaml')): SiteConfig {
  const raw = (parseYaml(fs.readFileSync(file, 'utf8')) ?? {}) as Record<string, unknown>;
  const pause = raw.pauseMs;
  if (!Array.isArray(pause) || pause.length !== 2 || !pause.every((n) => typeof n === 'number')) throw new Error('設定が正しくありません: pauseMs は [最小, 最大] の数');
  const app = (raw.application ?? {}) as Record<string, unknown>;
  const attendees = app.attendees == null ? null : Number(app.attendees);
  if (attendees !== null && (!Number.isInteger(attendees) || attendees < 1 || attendees > 99999)) {
    throw new Error('設定が正しくありません: application.attendees は 1〜99999 の整数（半角数字 5 文字まで）');
  }
  return {
    baseUrl: str(raw.baseUrl, 'baseUrl'),
    timezone: str(raw.timezone, 'timezone'),
    pauseMs: [pause[0], pause[1]],
    maxRetries: Number(raw.maxRetries ?? 3),
    maxRoomsPerView: positiveInt(raw.maxRoomsPerView ?? 6, 'maxRoomsPerView'),
    application: {
      purpose: str(app.purpose ?? 'ダンス', 'application.purpose'),
      content: String(app.content ?? '').trim(),
      genre: String(app.genre ?? '').trim(),
      attendees,
      sound: String(app.sound ?? '').trim(),
    },
    at: {
      loginLeadMinutes: Number((raw.at as Record<string, unknown> | undefined)?.loginLeadMinutes ?? 5),
      sessionSafeMinutes: Number((raw.at as Record<string, unknown> | undefined)?.sessionSafeMinutes ?? 11),
    },
    rules: { provisionalPaymentBusinessDays: Number((raw.rules as Record<string, unknown> | undefined)?.provisionalPaymentBusinessDays ?? 5) },
    runWindow: parseRunWindow(raw.runWindow),
  };
}

/** runWindow を確かめて形にする。書いていない項目は、いちばん狭い決まり（平日の 09:00〜24:00）にする。 */
export function parseRunWindow(raw: unknown): RunWindow {
  const w = (raw ?? {}) as Record<string, unknown>;
  const time = (v: unknown, fallback: string, what: string) => {
    const t = v == null ? fallback : String(v).trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(t)) throw new Error(`設定が正しくありません: runWindow.${what} は HH:MM（00:00〜24:00）で書いてください`);
    return t;
  };
  const start = time(w.start, '09:00', 'start');
  const end = time(w.end, '24:00', 'end');
  if (start >= end) throw new Error('設定が正しくありません: runWindow.start は end より前にしてください');
  const extra = w.extraHolidays ?? [];
  if (!Array.isArray(extra) || !extra.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d)))) {
    throw new Error('設定が正しくありません: runWindow.extraHolidays は YYYY-MM-DD の一覧で書いてください');
  }
  return { start, end, weekdaysOnly: w.weekdaysOnly !== false, extraHolidays: extra.map(String) };
}

export function findFacility(cfg: FacilityConfig, name: string): Facility | undefined {
  const key = norm(name);
  return cfg.facilities.find((f) => [f.name, ...f.aliases].some((n) => norm(n) === key));
}

/** 呼び名が見つからないときの候補。文字（2文字ずつ）の共通が多い順。 */
export function suggestFacilities(cfg: FacilityConfig, name: string, limit = 5): string[] {
  const bigrams = (s: string) => { const n = norm(s); const set = new Set<string>(); for (let i = 0; i < n.length - 1; i++) set.add(n.slice(i, i + 2)); return set; };
  const target = bigrams(name);
  return cfg.facilities
    .map((f) => ({ name: f.name, score: [...bigrams(f.name)].filter((b) => target.has(b)).length }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.name);
}
