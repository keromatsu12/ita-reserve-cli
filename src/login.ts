import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import type { SiteConfig } from './config.ts';

export const STATE_PATH = path.resolve('storage/state.json');

/**
 * ログイン後の画面かどうか（ブラウザ内で評価する式）。
 * ログイン前の画面（Welcome.cgi）でもゲストでもなく、「ゲストログイン中」の表示が無く、ログアウトのリンクがある。
 * ログアウトは、処理選択画面では文字ではなく画像のリンク（alt「ログアウトボタン」、onclick に 'Logout'）なので、どちらも見る。
 * 利用者番号やパスワードの欄には触らない。
 */
export const LOGGED_IN_JS = String.raw`(() => {
  const path = location.pathname;
  if (!path.includes('/eshisetsu/') || path.endsWith('/Welcome.cgi')) return false;
  const body = document.body ? document.body.innerText : '';
  if (body.includes('ゲストログイン中')) return false;
  return [...document.querySelectorAll('a')].some((a) => {
    const img = a.querySelector('img');
    return (a.textContent || '').trim() === 'ログアウト' || (img && (img.alt || '').includes('ログアウト')) || (a.getAttribute('onclick') || '').includes("'Logout'");
  });
})()`;

export interface LoginOptions {
  /** ログイン後もブラウザを開いたままにする（調査用。別のスクリプトが CDP でつなぐ） */
  keep?: boolean;
  port?: number;
  /** ログインを待つ時間（分） */
  waitMinutes?: number;
}

/**
 * headed のブラウザでログイン画面を開き、利用者が手でログインし終わるのを待って、storageState を保存する。
 * パスワードは、このプログラムも読まないし、どこにも書かない。
 */
export async function login(site: SiteConfig, opts: LoginOptions = {}): Promise<void> {
  const port = opts.port ?? 9222;
  const browser = await chromium.launch({ headless: false, args: opts.keep ? [`--remote-debugging-port=${port}`] : [] });
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(site.baseUrl);
  console.log('ブラウザでログインしてください（利用者番号とパスワードは、ブラウザの画面に入れます）。待っています…');

  try {
    await page.waitForFunction(LOGGED_IN_JS, undefined, { timeout: (opts.waitMinutes ?? 10) * 60_000, polling: 1000 });
  } catch {
    await browser.close();
    throw new Error(`ログインを ${opts.waitMinutes ?? 10} 分待ちましたが、ログイン後の画面になりませんでした。もう一度 login を実行してください。`);
  }

  const state = await context.storageState();
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  const storage = state.origins.reduce((n, o) => n + o.localStorage.length, 0);
  console.log(`ログインを確認し、${path.relative('.', STATE_PATH)} に保存しました（cookie ${state.cookies.length} 件、localStorage ${storage} 件。値は表示しません）。`);

  if (opts.keep) {
    console.log(`ブラウザを開いたままにします（CDP のポート ${port}）。閉じるときは、ブラウザのウィンドウを閉じてください。`);
    await new Promise<void>((resolve) => browser.on('disconnected', () => resolve()));
  } else {
    await browser.close();
  }
}
