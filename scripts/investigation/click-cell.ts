// 調査用。カレンダーの 1 マス（日付の見出し・時間帯の行）を押して、直後の画面を dump する
//   npx tsx scripts/click-cell.ts <dump名> "12月22日" "09:00"
import { chromium } from 'playwright';
import { dump } from './explore.ts';
const [name, day, time] = process.argv.slice(2);
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0].pages()[0];
await page.evaluate('window.__name = window.__name || function (f) { return f; };');
await page.evaluate("document.querySelectorAll('[data-ita-target]').forEach((e) => e.removeAttribute('data-ita-target'))");
const found = await page.evaluate(`((day, time) => {
  const text = (e) => (e.textContent || '').replace(/\s+/g, ' ').trim();
  const table = document.querySelector('p.day').closest('table');
  const days = [...table.querySelector('tr p.day').closest('tr').querySelectorAll('p.day')].map(text);
  const col = days.indexOf(day);
  for (const tr of table.rows) {
    const t = tr.querySelector('td.facmdstime');
    if (!t || !text(t).startsWith(time)) continue;
    const cells = [...tr.querySelectorAll('td')].filter((c) => c !== t && !c.classList.contains('facmds'));
    const inp = cells[col] && cells[col].querySelector('input[type=image]');
    if (inp) { inp.setAttribute('data-ita-target', '1'); return true; }
  }
  return false;
})(${JSON.stringify(day)}, ${JSON.stringify(time)})`);
if (!found) { console.log('そのマスに、押せる「空」がありません'); await browser.close(); process.exit(1); }
await new Promise((r) => setTimeout(r, 1500));
await page.locator('[data-ita-target]').click();
await page.waitForLoadState('load');
await new Promise((r) => setTimeout(r, 800));
await dump(page, name);
await browser.close();
