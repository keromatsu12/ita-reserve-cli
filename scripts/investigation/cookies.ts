// 調査用。開いているブラウザの cookie の名前と有効期限だけを、CDP（Network.getAllCookies）で出す。値は出さない
import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const ctx = browser.contexts()[0];
const session = await ctx.newCDPSession(ctx.pages()[0]);
const { cookies } = (await session.send('Network.getAllCookies')) as { cookies: { name: string; expires: number }[] };
console.log('now(UTC)', new Date().toISOString(), ' cookie数', cookies.length);
for (const c of cookies.filter((c) => /JSESSIONID|growone/.test(c.name))) {
  console.log(c.name, c.expires === -1 ? 'session' : new Date(c.expires * 1000).toISOString());
}
await browser.close();
