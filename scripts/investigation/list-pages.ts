// 調査用。予約一覧照会を、次のページが無くなるまで読み、「2026年12月」「2027年」の行だけを出す（氏名などは読まない）
import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0].pages()[0];
const readRows = () => page.evaluate(String.raw`[...document.querySelectorAll('tr[onclick*="txtApplyUniqKey"]')].map((tr) => {
  const t = (tr.textContent || '').replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').trim();
  return t.replace(/setWeekImage[^;]*;?/g, '').replace(/\/\/-->/g, '').replace(/\s+/g, ' ').trim();
})`) as Promise<string[]>;
let total = 0;
for (let p = 1; p <= 12; p++) {
  await page.evaluate('window.__name = window.__name || function (f) { return f; };');
  const rows = await readRows();
  total += rows.length;
  const first = rows[0]?.slice(0, 16), last = rows.at(-1)?.slice(0, 16);
  console.log(`ページ ${p}: ${rows.length} 件 (${first} 〜 ${last})`);
  for (const r of rows) if (/2026年12月|2027年/.test(r.slice(0, 14))) console.log('   ', r.slice(0, 120));
  const next = page.getByRole('link', { name: '次のページボタン' });
  if (!(await next.count())) break;
  await new Promise((r) => setTimeout(r, 1500));
  const before = rows.join('|');
  await next.first().click();
  await page.waitForLoadState('load');
  await new Promise((r) => setTimeout(r, 800));
  if ((await readRows()).join('|') === before) break;
}
console.log('合計', total, '件');
await browser.close();
