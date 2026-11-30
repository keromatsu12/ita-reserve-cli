import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { norm } from './util.ts';

export interface Slot { name: string; start: string; end: string }
export interface Facility {
  /** LINE での呼び名（正式） */
  name: string;
  aliases: string[];
  /** サイトの「種類」「場所」「部屋名」の表示文字 */
  type: string;
  place: string;
  room: string;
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
}
export interface SiteConfig {
  baseUrl: string;
  timezone: string;
  pauseMs: [number, number];
  maxRetries: number;
  application: ApplicationConfig;
  /** book --at の待ち方 */
  at: { loginLeadMinutes: number; sessionSafeMinutes: number };
  /** 区が変えることのある予約のルール */
  rules: { provisionalPaymentBusinessDays: number };
}

export const fromRoot =(rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`設定が正しくありません: ${what} が文字列ではありません`);
  return v.trim();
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
  }));
  return { slots, facilities };
}

export function loadFacilityConfig(file = fromRoot('config/facilities.yaml')): FacilityConfig {
  return parseFacilityConfig(parseYaml(fs.readFileSync(file, 'utf8')));
}

export function loadSiteConfig(file = fromRoot('config/site.yaml')): SiteConfig {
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
    application: {
      purpose: str(app.purpose ?? 'ダンス', 'application.purpose'),
      content: String(app.content ?? '').trim(),
      genre: String(app.genre ?? '').trim(),
      attendees,
    },
    at: {
      loginLeadMinutes: Number((raw.at as Record<string, unknown> | undefined)?.loginLeadMinutes ?? 5),
      sessionSafeMinutes: Number((raw.at as Record<string, unknown> | undefined)?.sessionSafeMinutes ?? 11),
    },
    rules: { provisionalPaymentBusinessDays: Number((raw.rules as Record<string, unknown> | undefined)?.provisionalPaymentBusinessDays ?? 5) },
  };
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
