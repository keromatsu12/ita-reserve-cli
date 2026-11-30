// 調査用ブラウザ（browser-keep.ts が起動したもの）だけを閉じる
import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://localhost:9222');
await browser.close(); // CDP 接続の close は、Playwright が起動した場合はブラウザごと閉じる
