// 調査用。CDP でつないだブラウザを、ログアウトせずに閉じる（サーバー側のセッションはそのまま）
import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const ctx = browser.contexts()[0];
const s = await ctx.newCDPSession(ctx.pages()[0]);
await s.send('Browser.close').catch(() => {});
