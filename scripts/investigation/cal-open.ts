// 調査用。開いているカレンダーの、申込める「空」のマス（input type=image）の日付と時間帯を出す
import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0].pages()[0];
const out = (await page.evaluate(String.raw`(() => {
  const text = (e) => (e.textContent || '').replace(/\s+/g, ' ').trim();
  const table = document.querySelector('p.day').closest('table');
  const days = [...table.querySelector('tr p.day').closest('tr').querySelectorAll('p.day')].map(text);
  const res = [];
  let fac = '';
  for (const tr of table.rows) {
    const n = tr.querySelector('td.facmds'); if (n) fac = text(n);
    const t = tr.querySelector('td.facmdstime'); if (!t) continue;
    [...tr.querySelectorAll('td')].filter((c) => c !== t && !c.classList.contains('facmds')).forEach((c, i) => {
      const inp = c.querySelector('input[type=image]');
      if (inp) res.push(days[i] + ' ' + text(t) + ' [' + inp.alt + ']');
    });
  }
  return res;
})()`)) as string[];
console.log(out.join('\n'));
await browser.close();
