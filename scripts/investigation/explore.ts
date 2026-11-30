// 調査用。画面ごとに スクリーンショット・HTML・押せるものの一覧 を runs/explore/ に残す。
// 使い方: npx tsx scripts/explore.ts <ステップ名>...  （段 A の調査専用。予約はしない）
import { chromium, type Page } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

export const BASE = 'https://www.itabashi-shisetsu-yoyaku.jp/eshisetsu/';
export const OUT = path.resolve('runs/explore');

export async function dump(page: Page, name: string) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
  fs.writeFileSync(path.join(OUT, `${name}.html`), await page.content());
  const info = await page.evaluate(() => {
    const t = (e: Element) => (e.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      url: location.href,
      title: document.title,
      headings: [...document.querySelectorAll('h1,h2,h3,caption,legend')].map(t),
      rows: [...document.querySelectorAll('tr[onclick],td[onclick],li[onclick],div[onclick]')].map((e) => ({ tag: e.tagName, text: t(e), onclick: e.getAttribute('onclick') })),
      buttons: [...document.querySelectorAll('input[type=submit],input[type=button],input[type=image],button')].filter(
        // ソフトウェアキーボードのキー（alt なし・名前が1文字か Backspace/Close/Shift）は除く
        (e) => !(e.getAttribute('type') === 'image' && !e.getAttribute('alt') && /^(.|Backspace|Close|Shift)$/.test(e.getAttribute('name') || '')),
      ).map((e) => ({
        tag: e.tagName, type: e.getAttribute('type'), name: e.getAttribute('name'), value: e.getAttribute('value'), alt: e.getAttribute('alt'), text: t(e),
      })),
      links: [...document.querySelectorAll('a')].map((e) => ({ text: t(e), href: e.getAttribute('href'), onclick: e.getAttribute('onclick') })),
      selects: [...document.querySelectorAll('select')].map((e) => ({ name: e.getAttribute('name'), options: [...e.querySelectorAll('option')].map(t) })),
      inputs: [...document.querySelectorAll('input:not([type=submit]):not([type=button]):not([type=image]):not([type=hidden])')].map((e) => ({
        type: e.getAttribute('type'), name: e.getAttribute('name'), value: e.getAttribute('value'), id: e.id, label: t(e.closest('label') ?? e.parentElement ?? e),
      })),
      imgAlts: [...new Set([...document.querySelectorAll('img')].map((e) => e.getAttribute('alt') ?? ''))],
      frames: [...document.querySelectorAll('iframe,frame')].map((e) => e.getAttribute('src')),
    };
  });
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(info, null, 2));
  console.log(`--- ${name} --- ${info.title} (${info.url})`);
  return info;
}

export async function open() {
  const browser = await chromium.launch({ headless: false, slowMo: 300 });
  const ctx = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript('window.__name = window.__name || function (f) { return f; };');
  const page = await ctx.newPage();
  return { browser, page };
}

if (process.argv[1]?.endsWith('explore.ts')) {
  const { browser, page } = await open();
  await page.goto(BASE);
  await page.waitForLoadState('networkidle');
  await dump(page, '01-top');
  await browser.close();
}
