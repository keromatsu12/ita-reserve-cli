// 調査用。起動したままのブラウザにつないで、1つの操作をして dump する。
//   npx tsx scripts/step.ts <dump名> [goto|link:<文言>|click:<文言>|check:<ラベル>|none]
import { chromium } from 'playwright';
import { BASE, dump } from './explore.ts';

const [name, action = 'none'] = process.argv.slice(2);
const browser = await chromium.connectOverCDP('http://localhost:9222');
const ctx = browser.contexts()[0];
await ctx.addInitScript('window.__name = window.__name || function (f) { return f; };');
const page = ctx.pages()[0];
await new Promise((r) => setTimeout(r, 1500)); // サイトに負荷をかけない
if (action === 'goto') await page.goto(BASE);
else if (action.startsWith('link:')) await page.getByRole('link', { name: action.slice(5) }).first().click();
else if (action.startsWith('cal:')) {
  // cal:YYYY-MM-DD:month|week  表示開始日と表示日数を変えて「表示」を押す
  const [, ymd, span] = action.split(':');
  const [y, m, d] = ymd.split('-');
  await page.selectOption('#optYear', y);
  await page.selectOption('#optMonth', m);
  await page.selectOption('#optDay', d);
  await page.getByRole('link', { name: span === 'month' ? /31日表示/ : /7日表示/ }).click();
  await new Promise((r) => setTimeout(r, 800));
  await page.getByRole('link', { name: '表示ボタン' }).click();
}
else if (action.startsWith('btn:')) await page.getByRole('button', { name: action.slice(4) }).first().click();
else if (action.startsWith('rows:')) { for (const n of action.slice(5).split('|')) { await page.getByRole('row', { name: n }).first().click(); await new Promise((r) => setTimeout(r, 500)); } }
else if (action.startsWith('row:')) await page.getByRole('row', { name: action.slice(4) }).first().click();
else if (action.startsWith('click:')) await page.getByText(action.slice(6)).first().click();
await page.waitForLoadState('networkidle');
await page.evaluate('window.__name = window.__name || function (f) { return f; };');
await dump(page, name);
await browser.close(); // CDP の接続だけ切る（ブラウザは残る）
