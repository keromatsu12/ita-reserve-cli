// 調査用。開いているカレンダーの、マスの alt の種類と数・入力欄（input）の数を出す
import { chromium } from 'playwright';
import { EXTRACT_CALENDAR_JS, type RawCalendar } from '../../src/calendar.ts';
const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser.contexts()[0].pages()[0];
const raw = (await page.evaluate(EXTRACT_CALENDAR_JS)) as RawCalendar;
const counts: Record<string, number> = {};
for (const f of raw.facilities) for (const s of f.slots) for (const c of s.cells) counts[c ?? '(なし)'] = (counts[c ?? '(なし)'] ?? 0) + 1;
console.log(raw.days[0], raw.days.at(-1), JSON.stringify(counts, null, 1));
console.log('input[type=image] in table:', await page.locator('table input[type=image]').count());
await browser.close();
