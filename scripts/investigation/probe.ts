// 調査用。開いているブラウザの今の画面が、ログイン検知の条件を満たすかを項目ごとに出す（個人の情報は出さない）
import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://localhost:9222');
for (const page of browser.contexts()[0].pages()) {
  const r = await page.evaluate(`(() => ({
    url: location.pathname,
    title: document.title,
    guestText: (document.body ? document.body.innerText : '').includes('ゲストログイン中'),
    logoutLinks: [...document.querySelectorAll('a')].filter((a) => (a.textContent || '').includes('ログアウト')).map((a) => JSON.stringify((a.textContent || '').trim())),
    leftMenu: [...document.querySelectorAll('a')].map((a) => (a.textContent || '').trim()).filter((t) => t && t.length < 12),
  }))()`);
  console.log(JSON.stringify(r));
}
await browser.close();
