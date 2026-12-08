import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import type { SiteConfig } from '../config.ts';
import { median, sleep } from '../util.ts';

/** やり直さずに止まるエラーの親。リトライの対象にしない。 */
export class StopError extends Error {}

/**
 * やり直しても結果が変わらない失敗（入力がはじかれた、設定の部屋が画面に無い など）。
 * やり直すと同じ画面まで何度も進み直してサイトに負荷をかけるので、1 回で止める。
 */
export class NoRetryError extends StopError {
  constructor(message: string) {
    super(message);
    this.name = 'NoRetryError';
  }
}

/** やり直しの上限まで失敗したとき。止まる前に、予約一覧の確認はする（StopError なので book が受け止める）。 */
export class RetryExhaustedError extends StopError {
  constructor(message: string) {
    super(message);
    this.name = 'RetryExhaustedError';
  }
}

/** アクセス集中・CAPTCHA などで、サイトが受け付けないとき。やり直さず、何もせずに止まる。 */
export class BlockedError extends StopError {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedError';
  }
}

/** ログインできなかったとき。失敗を重ねてロックされないよう、やり直さずに止まる（値は文に入れない）。 */
export class LoginError extends StopError {
  constructor(message: string) {
    super(message);
    this.name = 'LoginError';
  }
}

const BLOCK_TEXT = /アクセスが?集中|アクセス集中|混み合って|混雑して|しばらくしてから|CAPTCHA|画像認証|ロボットではありません/i;
const CAPTCHA_SELECTOR = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .g-recaptcha, .h-captcha, [class*="captcha" i], [id*="captcha" i]';

export function timestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** runs/<日時>/ の中のフォルダ。番号は見る順。 */
export const RECORD_FOLDERS = {
  /** 必ず見る: 予約が確定した画面と、途中で止まった・失敗した画面 */
  must: '1_必ず見る',
  /** 見てほしい: 確定の前に中身を確かめる画面（料金確認・予約一覧・空き状況のカレンダー） */
  review: '2_見てほしい',
  /** 記録: それ以外の画面と、全部の画面の HTML（調べるとき用） */
  trace: '3_記録',
} as const;

const MUST_SEE = /^(予約完了|確定後の異常|確定の確認モーダル|error|blocked-|ログイン失敗|申込入力で止まった|予約一覧の確認で失敗)/;
const REVIEW = /^(料金確認|予約一覧照会|カレンダー-\d)/;

/** 画面の名前（record に渡す名前）から、スクリーンショットを置くフォルダを決める。 */
export function recordFolderOf(name: string): string {
  if (MUST_SEE.test(name)) return RECORD_FOLDERS.must;
  if (REVIEW.test(name)) return RECORD_FOLDERS.review;
  return RECORD_FOLDERS.trace;
}

/**
 * 1 回の実行の間の、ブラウザのページ 1 つ。画面を移る前の待ち、画面ごとの記録（runs/<日時>/）、アクセス集中の検知を受け持つ。
 * 並列には開かない（ページは 1 つだけ）。
 */
export class Session {
  private count = 0;
  blocked: string | null = null;

  constructor(
    readonly page: Page,
    readonly site: SiteConfig,
    readonly runDir: string,
    private readonly label = '',
  ) {
    fs.mkdirSync(runDir, { recursive: true });
    page.on('response', (res) => {
      // 画面の遷移（メインの文書）が 429・503 のときは、サイトが混み合っているとみなす
      if (res.request().resourceType() === 'document' && [429, 503].includes(res.status())) this.blocked = `HTTP ${res.status()}`;
      // サーバーの時計の標本。Date ヘッダは秒の単位に切り捨てられているので、秒の真ん中（+0.5 秒）にあたるとみなす
      const date = res.request().resourceType() === 'document' ? res.headers()['date'] : undefined;
      const serverMs = date ? Date.parse(date) : NaN;
      if (!Number.isNaN(serverMs)) this.clockSamples.push(serverMs + 500 - Date.now());
    });
    page.on('dialog', (dialog) => {
      this.log(`dialog(${dialog.type()}): ${dialog.message()}`);
      void dialog.dismiss();
    });
  }

  log(message: string) {
    fs.appendFileSync(path.join(this.runDir, 'log.txt'), `${new Date().toISOString()} ${this.label} ${message}\n`);
  }

  /** サーバーの時計 − PC の時計（ミリ秒）の標本。応答のたびに 1 つ増える */
  readonly clockSamples: number[] = [];

  /** サーバーの時計が PC の時計より何ミリ秒進んでいるか（標本の中央値。標本が無ければ 0）。 */
  clockOffsetMs(): number {
    return median(this.clockSamples);
  }

  /** true の間は、次の 1 回の pause を飛ばす（--at の開始の 1 回目。直前の通信は数分前なので、間隔を空ける必要が無い）。 */
  skipNextPause = false;

  /** 画面を移る前に 1〜2 秒（設定の pauseMs）待つ。 */
  async pause() {
    if (this.skipNextPause) {
      this.skipNextPause = false;
      return;
    }
    const [min, max] = this.site.pauseMs;
    await sleep(min + Math.random() * (max - min));
  }

  /** 直近に記録したスクリーンショットのパス。 */
  lastScreenshot = '';

  /**
   * 今の画面のスクリーンショットと HTML を残す。スクリーンショットのパスを返す。
   * スクリーンショットは、画面の名前で 3 つのフォルダに分ける（recordFolderOf）。HTML は調べるとき用なので、全部 3_記録 に置く。
   */
  async record(name: string): Promise<string> {
    const file = `${this.label}${String(++this.count).padStart(2, '0')}-${name}`;
    const shotDir = path.join(this.runDir, recordFolderOf(name));
    const logDir = path.join(this.runDir, RECORD_FOLDERS.trace);
    fs.mkdirSync(shotDir, { recursive: true });
    fs.mkdirSync(logDir, { recursive: true });
    const shot = path.join(shotDir, `${file}.png`);
    await this.page.screenshot({ path: shot, fullPage: true });
    fs.writeFileSync(path.join(logDir, `${file}.html`), await this.page.content());
    this.lastScreenshot = shot;
    return shot;
  }

  /** アクセス集中・CAPTCHA の表示が出ていたら止める。 */
  async guard(screen: string) {
    let reason = this.blocked;
    if (!reason) {
      const body = await this.page.evaluate('document.body ? document.body.innerText : ""') as string;
      const hit = BLOCK_TEXT.exec(body);
      if (hit) reason = `画面に「${hit[0]}」と出ています`;
      else if (await this.page.locator(CAPTCHA_SELECTOR).count()) reason = 'CAPTCHA の部品が出ています';
    }
    if (reason) {
      await this.record(`blocked-${screen}`).catch(() => {});
      throw new BlockedError(`サイトが受け付けない状態です（${reason}）。画面: ${screen}。何もせずに止まります。時間をおいてから、手で確かめてください。`);
    }
  }

  /** 今の画面のタイトル（「…（料金確認）」のような括弧内）に、期待する画面名が入っているか確かめる。違えば止める。 */
  async assertScreen(name: string) {
    const title = await this.page.title();
    if (!title.includes(`（${name}）`)) throw new Error(`画面が想定と違います: 「${name}」のはずが「${title}」`);
  }

  /** 1 つ操作して次の画面へ進む。待つ → 操作 → 読み込み → 検知 → 記録。 */
  async go(screen: string, action: () => Promise<void>, expectUrl: RegExp) {
    await this.pause();
    // 同じ URL の画面へ移る場合もあるので、目印を置き、新しい画面で消えたこと（＝読み込み直したこと）で移動を確かめる
    await this.page.evaluate('window.__itaMarker = 1');
    await action();
    await this.page.waitForFunction('!window.__itaMarker', undefined, { timeout: 30000 });
    await this.page.waitForURL(expectUrl, { waitUntil: 'load' });
    await this.guard(screen);
    await this.record(screen);
  }
}
