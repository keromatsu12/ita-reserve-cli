import path from 'node:path';
import { chromium } from 'playwright';
import { type Calendar, type CellPosition, type RawCalendar, interpretCalendar, positionOf, statusOf } from './calendar.ts';
import { monthStarts } from './check.ts';
import { type ConfirmCheck, type RawConfirm, compareConfirm } from './confirm.ts';
import { type FacilityConfig, type SiteConfig, findFacility } from './config.ts';
import { ApplyInputPage, type ApplyValues } from './pages/ApplyInputPage.ts';
import { CalendarPage } from './pages/CalendarPage.ts';
import { ConfirmPage, SubmitUncertainError, type SubmitResult } from './pages/ConfirmPage.ts';
import { LeftMenu } from './pages/LeftMenu.ts';
import { LookupMethodPage } from './pages/LookupMethodPage.ts';
import { PlaceSelectPage } from './pages/PlaceSelectPage.ts';
import { ReservationListPage } from './pages/ReservationListPage.ts';
import { RoomSelectPage } from './pages/RoomSelectPage.ts';
import { TypeSelectPage } from './pages/TypeSelectPage.ts';
import type { Wish } from './parse.ts';
import { type ReservationRow, matchesSlot } from './reservations.ts';
import { type AuthMode, openYoyakuMenu, signIn } from './site/auth.ts';
import { RetryExhaustedError, Session, StopError, timestamp } from './site/session.ts';
import { clockString, epochInZone, sleep, sleepUntil } from './util.ts';

/**
 * 1 回の申込。カレンダーで「表示」を押すと、選択済みの区分はリセットされる（サイトの確認メッセージ）。
 * そのため、1 回の申込は「同じ部屋で、同じ表示範囲（月）」の希望だけをまとめる。
 */
export interface ApplicationPlan {
  type: string;
  place: string;
  /** カレンダー・料金確認での部屋名（表示用。一緒に取る枠で部屋が 2 つなら「 + 」でつなぐ） */
  room: string;
  /** 部屋選択の画面で選ぶ名前（「半面」のときは room と違う） */
  selectRoom: string;
  /** カレンダーの表示開始日（月の 1 日。今月なら今日）。ここから 31 日分が出る */
  start: string;
  wishes: Wish[];
}

/** 一緒に取る枠のまとまり（同じ希望の、同じ第 N 希望）。 */
export const setKey = (w: Wish) => `${w.request}#${w.choice}`;

/**
 * 希望を「部屋 × 月」の申込に分ける。
 * 「+」で一緒に取る枠は、1 回の申込に入れて、全部選べるときだけ選ぶ（decideSlots）。そのため、部屋ではなく
 * 部屋選択（selectRoom。「半面」なら第１・第２が同じ）× 月でまとめる。
 */
export function planApplications(wishes: Wish[], cfg: FacilityConfig, today: string): ApplicationPlan[] {
  const plans = new Map<string, ApplicationPlan>();
  const seen = new Set<string>();
  const setSize = new Map<string, number>();
  for (const w of wishes) setSize.set(setKey(w), (setSize.get(setKey(w)) ?? 0) + 1);
  for (const w of wishes) {
    const dup = `${w.room}|${w.date}|${w.start}-${w.end}`;
    if (seen.has(dup)) continue; // 同じ枠が 2 行あっても、1 回だけ申し込む
    seen.add(dup);
    const f = findFacility(cfg, w.facility);
    if (!f) throw new Error(`施設「${w.facility}」が設定にありません`);
    const start = monthStarts([w.date], today)[0];
    const together = (setSize.get(setKey(w)) ?? 1) > 1;
    const key = together ? `${f.type}|${f.place}|sel:${f.selectRoom}|${start}` : `${f.type}|${f.place}|${f.room}|${start}`;
    const plan = plans.get(key) ?? { type: f.type, place: f.place, room: f.room, selectRoom: f.selectRoom, start, wishes: [] };
    if (!plan.room.split(' + ').includes(f.room)) plan.room = `${plan.room} + ${f.room}`;
    plan.wishes.push(w);
    plans.set(key, plan);
  }
  return [...plans.values()].sort((a, b) => a.start.localeCompare(b.start) || a.room.localeCompare(b.room, 'ja'));
}

/**
 * --at で、開始の何分前にログインするか。無操作でいても切れないと確かめた分数より、ログインの前倒しが長くならないようにする。
 * cli.ts は、この時刻が動かしてよい時間（runWindow）に入るかを、ブラウザを開く前に確かめる。
 */
export function loginLeadMinutes(site: SiteConfig): number {
  return Math.min(site.at.loginLeadMinutes, site.at.sessionSafeMinutes - 1);
}

const slotKey = (w: { room: string; date: string; start: string; end: string }) => `${w.room}|${w.date}|${w.start}-${w.end}`;

export interface BookOptions {
  today: string;
  headed?: boolean;
  auth: AuthMode;
  /** 申込入力に入れる値 */
  values: ApplyValues;
  /** 合計金額の上限（円）。超えるなら不一致にする */
  maxTotal?: number;
  /**
   * true のときだけ、料金確認が希望と全項目一致した申込の「確定ボタン」を押す。省略・false なら、絶対に押さない。
   * 1 つでも不一致なら押さず、残りの申込も進めずに止まる。
   */
  submit?: boolean;
  /** 1 回の実行で確定する枠の数の上限。省略は希望の件数（上限なし）。申込を組む前に、残りの枠数で選択を切る */
  max?: number;
  /** 先着の開始時刻（'HH:MM'。サイトのタイムゾーン）。この時刻まで待ってから、空き照会を始める */
  at?: string;
  /** 進み具合の知らせ（時刻つきで出す用）。省略なら出さない */
  log?: (message: string) => void;
  runsDir?: string;
}

export interface ApplicationResult {
  plan: ApplicationPlan;
  /** 選べた枠（カレンダーで「選択しています」にできたもの） */
  selected: Wish[];
  /** 選べなかった枠と理由（枠が埋まっていた・申込対象外・--max の上限 など） */
  skipped: { wish: Wish; reason: string }[];
  /** 料金確認の画面まで進んだときだけ。突き合わせの結果 */
  confirm?: { checks: ConfirmCheck[]; ok: boolean; raw: RawConfirm | null; screenshot: string };
  /** --submit のときだけ。確定した（done）か、押さずに止めた（stopped）か */
  submit?: { status: 'done'; result: SubmitResult } | { status: 'stopped'; reason: string };
}

export interface BookTiming {
  /** 指定した開始時刻（--at） */
  target: string;
  /** サーバーの時計 − PC の時計（ミリ秒）と、その標本の数 */
  offsetMs: number;
  samples: number;
  /** ログインを済ませた時刻・空き照会を始めた時刻・最初の料金確認に着いた時刻（サーバーの時計。HH:MM:SS.mmm） */
  loginDone: string;
  started: string;
  reachedConfirm?: string;
}

export interface BookOutput {
  mode: 'dry-run' | 'submit';
  results: ApplicationResult[];
  /** 希望（行 × 時間帯）ごとに、第何希望が取れたか */
  requests: RequestOutcome[];
  /** 予約一覧で、選んだ枠に一致した行 */
  found: ReservationRow[];
  /** 確定した枠の、予約一覧での行（状態・料金） */
  confirmedRows: ReservationRow[];
  /** 確定した枠で、予約一覧に載っていないもの（確定したのに載っていない。画面で確かめる） */
  missing: Wish[];
  /** 確定していない枠で、予約一覧に載っていた行（予約が入ってしまっている） */
  unexpected: ReservationRow[];
  /** 希望の枠のうち、選ばなかったのに予約一覧に載っていた行（前からある予約。カレンダーで「予約済み」だった枠） */
  existing: ReservationRow[];
  /** 予約一覧を確かめたか（選べた枠が無ければ、確かめない） */
  listChecked: boolean;
  listPages: number;
  /** 予約一覧の確認に失敗したときの理由。あれば、一覧で確かめられていない */
  listError?: string;
  /** 途中で止まったときの理由（不一致で残りを進めなかった・アクセス集中・確定後の異常 など） */
  stopped?: { kind: 'mismatch' | 'blocked' | 'uncertain' | 'other'; message: string };
  timing?: BookTiming;
  runDir: string;
}

export interface RequestOutcome {
  request: string;
  /** 日付・時間帯（表示用） */
  label: string;
  sourceLine: number;
  /** 希望の順の施設（一緒に取る枠は「 + 」でつなぐ） */
  choices: string[];
  /** 取れた（料金確認まで進めた）第何希望か（0 から）。取れなければ null */
  chosen: number | null;
  /** 第何希望まで試したか（数） */
  tried: number;
}

export interface Carry {
  /** あと何枠、選んでよいか（--max） */
  remaining: number;
  /** すでに埋まっていた・申込めなかった枠。やり直しのときに、取り直さない */
  unavailable: Set<string>;
  /** この実行で、すでに選んだ枠（別の希望で同じ枠を書いていても、2 回は選ばない） */
  chosen?: Set<string>;
}

export type SlotDecision = { wish: Wish; pos: CellPosition } | { wish: Wish; skip: string };

/**
 * どの枠を選ぶかを決める（画面を操作しない、純粋な判断）。
 * - すでに申込めないと分かった枠は、取り直さない（carry.unavailable）
 * - 選ぶ枠は、あと何枠まで（carry.remaining = --max の残り）を超えない。超える枠は飛ばす
 * - 申込める「空」（空いています）だけを選ぶ。埋まり・申込対象外・表に無い枠は飛ばして、取り直さない
 * - 「+」で一緒に取る枠（setKey が同じ枠）は、全部選べるときだけ選ぶ。1 つでも選べなければ、全部飛ばす
 */
export function decideSlots(wishes: Wish[], calendar: Calendar, raw: RawCalendar, carry: Carry): SlotDecision[] {
  const decisions = new Map<Wish, SlotDecision>();
  let planned = 0;
  const groups = new Map<string, Wish[]>();
  for (const w of wishes) groups.set(setKey(w), [...(groups.get(setKey(w)) ?? []), w]);
  for (const group of groups.values()) {
    // まず 1 枠ずつ、選べるかを見る
    const each = group.map((wish): SlotDecision => {
      if (carry.unavailable.has(slotKey(wish))) return { wish, skip: '申込めない枠（取り直さない）' };
      if (carry.chosen?.has(slotKey(wish))) return { wish, skip: '別の希望で選んだ枠' };
      const pos = positionOf(calendar, wish.room, wish.date, wish.start, wish.end);
      if (!pos) {
        carry.unavailable.add(slotKey(wish));
        return { wish, skip: '不明(表に無い)' };
      }
      const alt = raw.facilities[pos.facility].slots[pos.slot].cells[pos.col];
      if (alt !== '空いています') {
        carry.unavailable.add(slotKey(wish));
        return { wish, skip: statusOf(alt) };
      }
      return { wish, pos };
    });
    const ok = each.every((d) => 'pos' in d);
    if (ok && planned + group.length > carry.remaining) {
      for (const d of each) decisions.set(d.wish, { wish: d.wish, skip: '--max の上限' });
    } else if (ok) {
      planned += group.length;
      for (const d of each) decisions.set(d.wish, d);
    } else {
      for (const d of each) decisions.set(d.wish, 'pos' in d ? { wish: d.wish, skip: '一緒に取る枠のほかが取れない' } : d);
    }
  }
  return wishes.map((w) => decisions.get(w)!);
}

async function bookOne(session: Session, plan: ApplicationPlan, opts: BookOptions, carry: Carry): Promise<ApplicationResult> {
  await new LookupMethodPage(session).chooseFacility();
  await new TypeSelectPage(session).choose(plan.type);
  await new PlaceSelectPage(session).choose(plan.place);
  const rooms = new RoomSelectPage(session);
  await rooms.select([plan.selectRoom]);
  await rooms.next();

  const cal = new CalendarPage(session, true);
  const selected: Wish[] = [];
  const skipped: ApplicationResult['skipped'] = [];
  const years = await cal.availableYears();
  if (!years.includes(plan.start.slice(0, 4))) {
    for (const wish of plan.wishes) skipped.push({ wish, reason: `不明(年の選択肢に無い（${years.join('・')}）)` });
    return { plan, selected, skipped };
  }
  await cal.show(plan.start);
  const raw = await cal.readRaw();
  const calendar = interpretCalendar(raw, plan.start);

  // 申込の途中で枠が埋まっていたら、その枠を飛ばして残りで進める。何を押すかは decideSlots が決める
  const decisions = decideSlots(plan.wishes, calendar, raw, carry);
  for (const d of decisions) {
    if ('skip' in d) {
      skipped.push({ wish: d.wish, reason: d.skip });
    } else if (await cal.select(d.pos)) {
      selected.push(d.wish);
    } else {
      carry.unavailable.add(slotKey(d.wish));
      // 一緒に取る枠の一部だけを選んだまま進めない。選び直しは画面を最初からにする（この枠は、もう選ばない）
      if (decisions.some((o) => o !== d && 'pos' in o && setKey(o.wish) === setKey(d.wish))) {
        throw new Error(`一緒に取る枠の一部を選べませんでした（${slotKey(d.wish)}）`);
      }
      skipped.push({ wish: d.wish, reason: '不明(選べなかった)' });
    }
  }
  if (!selected.length) return { plan, selected, skipped }; // 全部埋まっていたら、何もせずに終わる
  const count = await cal.selectedCount();
  if (count !== selected.length) throw new Error(`「選択しています」のマスが ${count} 個です（選んだのは ${selected.length} 個）`);

  await cal.next();
  const apply = new ApplyInputPage(session);
  await apply.fill(opts.values);
  await apply.next();

  const confirmPage = new ConfirmPage(session);
  const confirmRaw = await confirmPage.read();
  const screenshot = session.lastScreenshot;
  const { checks, ok } = compareConfirm(confirmRaw, {
    slots: selected.map((w) => ({ room: w.room, date: w.date, start: w.start, end: w.end })),
    fields: opts.values,
    maxTotal: opts.maxTotal,
  });
  const result: ApplicationResult = { plan, selected, skipped, confirm: { checks, ok, raw: confirmRaw, screenshot } };

  if (opts.submit === true) {
    if (!ok) {
      // 1 つでも違えば、押さずに止まる
      result.submit = { status: 'stopped', reason: '料金確認が希望と一致しないので、確定ボタンを押していません' };
    } else if (!confirmRaw?.buttons?.confirm) {
      result.submit = { status: 'stopped', reason: '確定ボタンが画面に見つからないので、押していません' };
    } else {
      // 確定ボタンを押す、唯一の場所。--submit が付き、全項目が一致し、--max の範囲内（選択の時点で切ってある）のときだけ
      result.submit = { status: 'done', result: await confirmPage.agreeAndSubmit() };
    }
  }
  return result;
}

/**
 * 希望の枠ごとに、料金確認の画面まで進めて、希望と突き合わせる。
 * - 第 2 希望（「/」で並べた施設）があるときは、まず全部の希望の第 1 希望を申込み、選べなかった希望だけ第 2 希望を申込む（第 3 希望も同じ）。
 *   選べた希望の、後ろの希望は申込まない。
 * - opts.submit が true のときだけ、全項目が一致した申込の確定ボタンを押す（1 回だけ。やり直さない）。それ以外は、押さない。
 * - 突き合わせたら、確定しなかった申込は放棄する（左メニューで離れる）。最後に予約一覧を開いて、確定した枠が載ったこと／
 *   確定していない枠が載っていないことを確かめる。
 * - 失敗したら、その申込を最初からやり直す（設定の maxRetries まで。確定を押したあとは、やり直さない）。アクセス集中・ログイン失敗も、やり直さず止まる。
 * - opts.at があれば、その時刻の数分前にログインを済ませ、サーバーの時計に合わせて、時刻に空き照会を始める。
 */
export async function runBook(wishes: Wish[], cfg: FacilityConfig, site: SiteConfig, opts: BookOptions): Promise<BookOutput> {
  const log = opts.log ?? (() => {});
  const tz = site.timezone;
  const runDir = path.resolve(opts.runsDir ?? 'runs', timestamp());
  const max = opts.max ?? wishes.length;
  const rounds = Math.max(...wishes.map((w) => w.choice)) + 1;

  // --at: ログインを済ませる時刻まで、サイトに何もせずに待つ（PC の時計。数秒の違いは、このあとの測定で直す）
  let targetMs = 0;
  if (opts.at) {
    targetMs = epochInZone(opts.today, opts.at, tz);
    if (targetMs <= Date.now()) throw new Error(`指定時刻 ${opts.at} は、すでに過ぎています（今日は ${opts.today}）`);
    const leadMin = loginLeadMinutes(site);
    log(`開始時刻 ${opts.at}。その ${leadMin} 分前にログインします。それまで、サイトには何もしません。`);
    await sleepUntil(targetMs - leadMin * 60_000);
  }

  const headed = opts.headed || (opts.auth.kind === 'login' && !opts.auth.creds);
  const browser = await chromium.launch({ headless: !headed });
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
  const session = new Session(await context.newPage(), site, runDir, 'b-');
  const menu = new LeftMenu(session);
  const results: ApplicationResult[] = [];
  const out: BookOutput = { mode: opts.submit === true ? 'submit' : 'dry-run', results, requests: [], found: [], confirmedRows: [], missing: [], unexpected: [], existing: [], listChecked: false, listPages: 0, runDir };
  /** 希望（request）ごとに、取れた第何希望か。取れた希望の、後ろの希望は申込まない */
  const won = new Map<string, number>();
  const serverClock = (localMs: number) => clockString(localMs + session.clockOffsetMs(), tz);

  try {
    await signIn(session, opts.auth);
    if (opts.at) {
      const loginDone = serverClock(Date.now());
      log(`ログインを済ませました（サーバー時刻 ${loginDone}）。`);
      const offsetMs = session.clockOffsetMs();
      log(`サーバーの時計は PC より ${(offsetMs / 1000).toFixed(2)} 秒${offsetMs >= 0 ? '進んで' : '遅れて'}います（応答の Date ヘッダ ${session.clockSamples.length} 件の中央値）。サーバーの時計で ${opts.at} に始めます。`);
      await sleepUntil(targetMs, () => Date.now() + session.clockOffsetMs());
      session.skipNextPause = true; // 直前の通信は数分前。最初の 1 回は、待たずに押す
      out.timing = { target: opts.at, offsetMs, samples: session.clockSamples.length, loginDone, started: serverClock(Date.now()) };
      log(`時刻になりました（サーバー時刻 ${out.timing.started}）。空き照会を始めます。`);
    }
    await openYoyakuMenu(session);

    const carry: Carry = { remaining: max, unavailable: new Set(), chosen: new Set() };
    let opened = 0;
    try {
      // 第 1 希望を全部試してから、取れなかった希望だけ第 2 希望を試す（D-12）
      rounds: for (let round = 0; round < rounds; round++) {
        const plans = planApplications(wishes.filter((w) => w.choice === round && !won.has(w.request)), cfg, opts.today);
        if (round > 0 && plans.length) log(`第 ${round + 1} 希望を試します（${plans.length} 件の申込）。`);
        for (const plan of plans) {
          if (carry.remaining <= 0) {
            // --max の枠数に達した。残りの申込は、サイトを開かずに飛ばす
            results.push({ plan, selected: [], skipped: plan.wishes.map((wish) => ({ wish, reason: '--max の上限' })) });
            continue;
          }
          if (opened++ > 0) await menu.openYoyaku(); // 前の申込を放棄（または確定を終えて）、照会方法選択に戻る
          let lastError: unknown;
          let result: ApplicationResult | undefined;
          for (let attempt = 1; attempt <= site.maxRetries && !result; attempt++) {
            try {
              result = await bookOne(session, plan, opts, carry);
            } catch (e) {
              if (e instanceof StopError) throw e;
              lastError = e;
              session.log(`失敗（${attempt}/${site.maxRetries}）: ${(e as Error).message}`);
              await session.record('error').catch(() => {});
              await sleep(site.pauseMs[1]);
              if (attempt < site.maxRetries) await menu.openYoyaku();
            }
          }
          // やり直しの上限まで失敗した。それまでの結果は捨てずに、予約一覧を確かめてから止まる
          if (!result) throw new RetryExhaustedError(`${plan.room}: ${site.maxRetries} 回やり直しても進めませんでした（最後の失敗: ${(lastError as Error)?.message}）。残りの申込は進めません`);
          results.push(result);
          carry.remaining -= result.selected.length;
          for (const w of result.selected) {
            carry.chosen!.add(slotKey(w));
            won.set(w.request, w.choice);
          }
          if (out.timing && !out.timing.reachedConfirm && result.confirm) out.timing.reachedConfirm = serverClock(Date.now());
          if (result.submit?.status === 'done') log(`確定しました: ${plan.room}（${result.selected.length} 枠）`);
          if (result.submit?.status === 'stopped') {
            out.stopped = { kind: 'mismatch', message: `${plan.room}: ${result.submit.reason}。残りの申込は進めません。` };
            break rounds;
          }
        }
      }
    } catch (e) {
      if (!(e instanceof StopError)) throw e;
      // アクセス集中・確定後の異常など。それまでの結果は捨てずに返す
      out.stopped = { kind: e instanceof SubmitUncertainError ? 'uncertain' : e.name === 'BlockedError' ? 'blocked' : 'other', message: e.message };
    }

    // 予約一覧で確かめる。確定した枠は載っているはず、確定していない枠は載っていないはず
    const targets = results.flatMap((r) => r.selected);
    const confirmed = results.filter((r) => r.submit?.status === 'done').flatMap((r) => r.selected);
    // 確定を押して結果が分からなくなったときは、選んだ枠が確定したかもしれない。その枠が一覧に載っているかを見る
    const uncertain = out.stopped?.kind === 'uncertain';
    if (targets.length || uncertain) {
      try {
        await menu.openReservations();
        const lastDate = [...targets, ...wishes].map((t) => t.date).sort().at(-1)!;
        const list = await new ReservationListPage(session).readUntil(lastDate);
        out.listChecked = true;
        out.listPages = list.pages;
        const all = wishes;
        out.found = list.rows.filter((row) => (uncertain ? all : targets).some((t) => matchesSlot(row, t)));
        out.confirmedRows = list.rows.filter((row) => confirmed.some((t) => matchesSlot(row, t)));
        out.missing = confirmed.filter((w) => !list.rows.some((row) => matchesSlot(row, w)));
        const notConfirmed = (uncertain ? all : targets).filter((t) => !confirmed.some((c) => slotKey(c) === slotKey(t)));
        out.unexpected = list.rows.filter((row) => notConfirmed.some((t) => matchesSlot(row, t)));
        // 選ばなかった希望の枠が載っていれば、前からある予約（自分たちの承認待ちなど）。この実行で入ったものではない
        if (!uncertain) out.existing = list.rows.filter((row) => !targets.some((t) => matchesSlot(row, t)) && wishes.some((w) => matchesSlot(row, w)));
      } catch (e) {
        // 確認できなかったことを、結果と一緒に、はっきり出す（結果は捨てない）
        out.listError = (e as Error).message;
        await session.record('予約一覧の確認で失敗').catch(() => {});
      }
    }
  } finally {
    await menu.logout(); // 失敗しても続ける（途中で止まったときも、ログアウトしてから閉じる）
    await context.close();
    await browser.close();
  }
  out.requests = requestOutcomes(wishes, won, results);
  return out;
}

/** 希望ごとの結果。第何希望まで試して、どれが取れたか（取れなければ null）。 */
export function requestOutcomes(wishes: Wish[], won: Map<string, number>, results: ApplicationResult[]): RequestOutcome[] {
  const tried = new Set(results.flatMap((r) => r.plan.wishes.map(setKey)));
  const byRequest = new Map<string, Wish[]>();
  for (const w of wishes) byRequest.set(w.request, [...(byRequest.get(w.request) ?? []), w]);
  return [...byRequest.entries()].map(([request, ws]) => {
    const choices: string[] = [];
    for (const w of ws) choices[w.choice] = choices[w.choice] ? `${choices[w.choice]} + ${w.facility}` : w.facility;
    const first = ws[0];
    return {
      request,
      label: `${first.date} ${first.slot} ${first.start}-${first.end}`,
      sourceLine: first.sourceLine,
      choices,
      chosen: won.get(request) ?? null,
      tried: choices.filter((_, i) => ws.some((w) => w.choice === i && tried.has(setKey(w)))).length,
    };
  });
}
