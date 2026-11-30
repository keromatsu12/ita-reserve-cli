// 調査用。開いているカレンダー画面の表の構造を、要点だけ出す
import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0].pages()[0];
const out = await page.evaluate(`(() => {
  const t = (e) => (e.textContent || '').replace(/\s+/g, ' ').trim();
  const inner = [...document.querySelectorAll('table[summary]')];
  const alts = {};
  const tables = inner.map((tb) => {
    const rows = [...tb.querySelectorAll(':scope > tbody > tr, :scope > tr')];
    const head = rows.find((r) => r.querySelector('p.day'));
    const days = head ? [...head.querySelectorAll('th')].map((th) => { const p = th.querySelector('p.day'); return p ? t(p) + '/' + ([...th.querySelectorAll('img')].map((i) => i.alt).join(',')) : null; }).filter(Boolean) : [];
    const facs = [];
    let cur = null;
    rows.filter((r) => r !== head).forEach((r) => {
      const name = r.querySelector('td.facmds');
      if (name) { cur = { name: t(name), slots: [] }; facs.push(cur); }
      const time = r.querySelector('td.facmdstime');
      if (time && cur) {
        const cells = [...r.querySelectorAll('td')].filter((c) => !c.classList.contains('facmds') && !c.classList.contains('facmdstime'));
        cells.forEach((c) => { const a = (c.querySelector('img') || {}).alt || '(なし)'; alts[a] = (alts[a] || 0) + 1; });
        cur.slots.push({ time: t(time), nCells: cells.length });
      }
    });
    return { summary: tb.getAttribute('summary'), rowCount: rows.length, nDays: days.length, firstDay: days[0], lastDay: days[days.length - 1], holidayHeaders: days.filter((d) => /祝/.test(d)), facs };
  });
  return { tables, alts };
})()`);
console.log(JSON.stringify(out, null, 1));
await browser.close();
