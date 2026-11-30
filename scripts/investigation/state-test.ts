// 調査用。storage/state.json だけを読み込んだ新しいブラウザで、サイトの入口を開き、ログイン状態かを見る（個人情報は出さない）
import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ storageState: 'storage/state.json', locale: 'ja-JP' });
const page = await ctx.newPage();
await page.goto('https://www.itabashi-shisetsu-yoyaku.jp/eshisetsu/');
await page.waitForLoadState('load');
await new Promise((r) => setTimeout(r, 1500));
const info = await page.evaluate(`(() => ({
  path: location.pathname,
  title: document.title,
  guestText: (document.body.innerText || '').includes('ゲストログイン中'),
  hasLoginForm: !!document.querySelector('#txtRiyoshaCode'),
  hasUserNumber: (document.body.innerText || '').includes('利用者番号'),
  logoutLink: [...document.querySelectorAll('a')].some((a) => { const i = a.querySelector('img'); return (a.textContent || '').trim() === 'ログアウト' || (i && (i.alt || '').includes('ログアウト')); }),
}))()`);
console.log(JSON.stringify(info));
await page.screenshot({ path: 'runs/explore/c19-state-test.png', fullPage: true });
await browser.close();
