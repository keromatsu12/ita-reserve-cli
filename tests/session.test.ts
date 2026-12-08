import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSiteConfig } from '../src/config.ts';
import { inputMessageOf } from '../src/pages/ApplyInputPage.ts';
import { NoRetryError, RECORD_FOLDERS, RetryExhaustedError, Session, StopError, recordFolderOf } from '../src/site/session.ts';

describe('recordFolderOf（スクリーンショットの置き場所）', () => {
  it('予約が確定した画面と、止まった・失敗した画面は「必ず見る」', () => {
    for (const name of ['予約完了', '確定後の異常', '確定の確認モーダル', 'error', 'blocked-料金確認', 'ログイン失敗', '申込入力で止まった', '予約一覧の確認で失敗']) {
      expect(recordFolderOf(name)).toBe(RECORD_FOLDERS.must);
    }
  });
  it('料金確認・予約一覧・空き状況のカレンダーは「見てほしい」', () => {
    for (const name of ['料金確認', '予約一覧照会', '予約一覧照会-p2', 'カレンダー-2027-02-01']) {
      expect(recordFolderOf(name)).toBe(RECORD_FOLDERS.review);
    }
  });
  it('途中の画面は「記録」', () => {
    for (const name of ['ログイン', '処理選択', '種類選択', '場所選択', '部屋選択', 'カレンダー', '申込内容入力', '照会方法選択-1']) {
      expect(recordFolderOf(name)).toBe(RECORD_FOLDERS.trace);
    }
  });
});

describe('Session.record', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it('スクリーンショットはフォルダに分け、HTML は全部「記録」に置く', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.setContent('<html><body>テスト</body></html>');
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ita-test-')); // 一時領域に作る
    const session = new Session(page, { ...loadSiteConfig(), pauseMs: [0, 0] }, runDir, 'T-');
    const done = await session.record('予約完了');
    await session.record('料金確認');
    await session.record('処理選択');
    expect(done).toBe(path.join(runDir, RECORD_FOLDERS.must, 'T-01-予約完了.png'));
    expect(fs.readdirSync(path.join(runDir, RECORD_FOLDERS.must))).toEqual(['T-01-予約完了.png']);
    expect(fs.readdirSync(path.join(runDir, RECORD_FOLDERS.review))).toEqual(['T-02-料金確認.png']);
    expect(fs.readdirSync(path.join(runDir, RECORD_FOLDERS.trace)).sort()).toEqual(['T-01-予約完了.html', 'T-02-料金確認.html', 'T-03-処理選択.html', 'T-03-処理選択.png']);
    expect(runDir.startsWith(os.tmpdir())).toBe(true);
    fs.rmSync(runDir, { recursive: true, force: true });
  });
});

describe('やり直さない失敗', () => {
  it('NoRetryError と RetryExhaustedError は StopError（book・check はやり直さずに止まり、book は予約一覧を確かめる）', () => {
    expect(new NoRetryError('x')).toBeInstanceOf(StopError);
    expect(new RetryExhaustedError('x')).toBeInstanceOf(StopError);
  });

  it('申込内容入力の画面の文字から、はじかれた理由を取り出す', () => {
    const text = 'お知らせ\n処理選択に戻る\n●メッセージ\n音の調整 を選択してください。\n照会方法選択\n施設選択';
    expect(inputMessageOf(text)).toBe('音の調整 を選択してください。');
    expect(inputMessageOf('照会方法選択\n申込内容入力')).toBe('');
  });
});
