import path from 'node:path';
import { chromium } from 'playwright';
import { type Calendar, lookup } from './calendar.ts';
import { type FacilityConfig, type SiteConfig, findFacility } from './config.ts';
import { CalendarPage } from './pages/CalendarPage.ts';
import { LeftMenu } from './pages/LeftMenu.ts';
import { LookupMethodPage } from './pages/LookupMethodPage.ts';
import { PlaceSelectPage } from './pages/PlaceSelectPage.ts';
import { RoomSelectPage } from './pages/RoomSelectPage.ts';
import { TypeSelectPage } from './pages/TypeSelectPage.ts';
import type { Wish } from './parse.ts';
import { type AuthMode, openYoyaku } from './site/auth.ts';
import { Session, StopError, timestamp } from './site/session.ts';
import { addDays, sleep } from './util.ts';

export interface CheckResult extends Wish {
  /** 空き / 予約済み / 不明(alt の文字列) */
  status: string;
  /** 定員（表の部屋名に書いてあるとき。tableRows だけ） */
  capacity?: number | null;
}

export interface CheckOutput {
  results: CheckResult[];
  /**
   * 表に出た全部の行（部屋）の、希望の日付・時間帯の結果。facility は表の部屋名に定員を付けたもの。
   * 「半面」の部屋を選ぶと、表には第１・第２の 2 行が別の名前で出るので、提案（suggest）はこちらを使う。
   */
  tableRows: CheckResult[];
  /** 知らない alt の一覧（docs/site-notes.md に足す） */
  unknownAlts: string[];
  runDir: string;
}

export interface CheckOptions {
  today: string;
  /** 入り方。省略はゲスト。ログインなら、ウェブで申込める「空き」と「申込対象外」を分けて読める */
  auth?: AuthMode;
  headed?: boolean;
  /** runs/ の置き場所 */
  runsDir?: string;
}

export interface PlaceGroup {
  type: string;
  place: string;
  /** 部屋選択の画面で選ぶ名前（selectRoom） */
  rooms: string[];
  wishes: Wish[];
}

/**
 * 同じ場所（種類＋場所）の希望をまとめる。1 回の画面の流れで、そのまとまりの部屋・全月を読む。
 * 1 つのまとまりの部屋は maxRooms まで（1 画面に並べる部屋の数。サイトの上限は確かめていない）。超えたら分ける。
 */
export function groupByPlace(wishes: Wish[], cfg: FacilityConfig, maxRooms = Infinity): PlaceGroup[] {
  const groups: { key: string; group: PlaceGroup }[] = [];
  const byRoom = new Map<string, PlaceGroup>();
  for (const w of wishes) {
    const f = findFacility(cfg, w.facility);
    if (!f) throw new Error(`施設「${w.facility}」が設定にありません`);
    const key = `${f.type}|${f.place}`;
    // 部屋選択の画面で選ぶのは selectRoom（「半面」なら第１・第２の 2 つの room が同じ selectRoom）
    let g = byRoom.get(`${key}|${f.selectRoom}`);
    if (!g) {
      g = groups.find((x) => x.key === key && x.group.rooms.length < maxRooms)?.group;
      if (!g) {
        g = { type: f.type, place: f.place, rooms: [], wishes: [] };
        groups.push({ key, group: g });
      }
      g.rooms.push(f.selectRoom);
      byRoom.set(`${key}|${f.selectRoom}`, g);
    }
    g.wishes.push(w);
  }
  return groups.map((x) => x.group);
}

/**
 * 月ごとの表示開始日。月の 1 日（今月なら今日）から 31 日表示にすると、その月の終わりまで入る。
 * 同じ月の希望は 1 回の表示でまとめて読む。
 */
export function monthStarts(dates: string[], today: string): string[] {
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))].sort();
  return months.map((m) => (`${m}-01` < today ? today : `${m}-01`)).filter((d, i, a) => a.indexOf(d) === i);
}

/** 希望の日が入る表示開始日（表示開始日から 31 日分）。 */
function startFor(date: string, starts: string[]): string {
  return starts.filter((s) => s <= date && date <= addDays(s, 30)).at(-1) ?? starts[0];
}

/** 表の全部の行について、希望の日付・時間帯（表の範囲に入るもの）の結果を出す。部屋は表の順、日付・時間帯は希望の順。 */
export function tableRowsOf(cal: Calendar, wishes: Wish[]): CheckResult[] {
  const slots = new Map<string, Wish>();
  for (const w of wishes) {
    if (w.date < cal.from || w.date > cal.to) continue;
    const key = `${w.date}|${w.start}-${w.end}`;
    if (!slots.has(key)) slots.set(key, w);
  }
  const rows: CheckResult[] = [];
  for (const room of cal.rooms) {
    const cap = cal.capacities.get(room);
    const label = cap == null ? room : `${room}(${cap}名)`;
    for (const w of slots.values()) {
      rows.push({
        date: w.date, slot: w.slot, start: w.start, end: w.end, facility: label, room, sourceLine: w.sourceLine,
        request: w.request, choice: 0, status: lookup(cal, room, w.date, w.start, w.end), capacity: cap ?? null,
      });
    }
  }
  return rows;
}

async function checkGroup(
  session: Session,
  group: PlaceGroup,
  today: string,
  auth: AuthMode,
): Promise<{ found: { wish: Wish; status: string }[]; tableRows: CheckResult[] }> {
  await openYoyaku(session, auth);
  await new LookupMethodPage(session).chooseFacility();
  await new TypeSelectPage(session).choose(group.type);
  await new PlaceSelectPage(session).choose(group.place);
  const rooms = new RoomSelectPage(session);
  await rooms.select(group.rooms);
  await rooms.next();

  const calendar = new CalendarPage(session, auth.kind === 'login');
  const years = await calendar.availableYears();
  const starts = monthStarts(group.wishes.map((w) => w.date), today);
  const calendars = new Map<string, Calendar | string>();
  for (const start of starts) {
    if (!years.includes(start.slice(0, 4))) {
      calendars.set(start, `年の選択肢に無い（${years.join('・')}）`);
      continue;
    }
    await calendar.show(start);
    calendars.set(start, await calendar.read(start));
  }
  await new LeftMenu(session).logout();

  const found = group.wishes.map((wish) => {
    const cal = calendars.get(startFor(wish.date, starts));
    if (typeof cal === 'string') return { wish, status: `不明(${cal})` };
    return { wish, status: cal ? lookup(cal, wish.room, wish.date, wish.start, wish.end) : '不明(表に無い)' };
  });
  const tableRows = starts.flatMap((start) => {
    const cal = calendars.get(start);
    return cal && typeof cal !== 'string' ? tableRowsOf(cal, group.wishes.filter((w) => startFor(w.date, starts) === start)) : [];
  });
  return { found, tableRows };
}

/**
 * ゲストで空きを照会する。場所ごとに 1 回の流れで、その場所の全部屋・全月を読む。
 * 失敗したら、その場所を最初からやり直す（設定の maxRetries まで）。アクセス集中・CAPTCHA のときはやり直さず止まる（BlockedError）。
 */
export async function checkWishes(wishes: Wish[], cfg: FacilityConfig, site: SiteConfig, opts: CheckOptions): Promise<CheckOutput> {
  const runDir = path.resolve(opts.runsDir ?? 'runs', timestamp());
  // 手でログインするときは、画面が要る
  const headed = opts.headed || (opts.auth?.kind === 'login' && !opts.auth.creds);
  const browser = await chromium.launch({ headless: !headed });
  const found = new Map<Wish, string>();
  const tableRows: CheckResult[] = [];
  try {
    const groups = groupByPlace(wishes, cfg, site.maxRoomsPerView);
    for (const [gi, group] of groups.entries()) {
      let lastError: unknown;
      for (let attempt = 1; attempt <= site.maxRetries; attempt++) {
        const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
        const page = await context.newPage();
        const session = new Session(page, site, runDir, `g${gi + 1}a${attempt}-`);
        try {
          const r = await checkGroup(session, group, opts.today, opts.auth ?? { kind: 'guest' });
          for (const f of r.found) found.set(f.wish, f.status);
          tableRows.push(...r.tableRows);
          lastError = undefined;
          break;
        } catch (e) {
          if (e instanceof StopError) throw e;
          lastError = e;
          session.log(`失敗（${attempt}/${site.maxRetries}）: ${(e as Error).message}`);
          await session.record('error').catch(() => {});
          await sleep(site.pauseMs[1]);
        } finally {
          await context.close();
        }
      }
      if (lastError) throw lastError;
    }
  } finally {
    await browser.close();
  }

  const results = wishes.map((w) => ({ ...w, status: found.get(w) ?? '不明(照会していない)' }));
  // 「表に無い」「照会していない」などはツールの側の理由で、サイトの alt ではないので除く
  const notAlt = new Set(['表に無い', '照会していない']);
  const unknownAlts = [
    ...new Set(
      [...results, ...tableRows]
        .map((r) => /^不明\((.*)\)$/.exec(r.status)?.[1])
        .filter((x): x is string => !!x && !notAlt.has(x) && !x.startsWith('年の選択肢に無い')),
    ),
  ];
  return { results, tableRows, unknownAlts, runDir };
}
