// 調査用。headed の Chromium を起動したままにする（CDP のポート 9222）。止めるときは Ctrl+C か、ウィンドウを閉じる。
import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: false, args: ['--remote-debugging-port=9222'] });
const ctx = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
await ctx.newPage();
console.log('ready');
browser.on('disconnected', () => process.exit(0));
await new Promise(() => {});
