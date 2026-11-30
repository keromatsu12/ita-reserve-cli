import { type RawConfirm, EXTRACT_CONFIRM_JS } from '../confirm.ts';
import { StopError } from '../site/session.ts';
import { sleep } from '../util.ts';
import { BasePage } from './BasePage.ts';

/**
 * 確定ボタンを押したあとに、結果が分からなくなったとき。やり直さずに止まる。
 * 確定は 1 回しか押さない（「確定ボタンは 2 度押ししないでください」）。予約が入ったかは、予約一覧で確かめる。
 */
export class SubmitUncertainError extends StopError {
  constructor(message: string) {
    super(message);
    this.name = 'SubmitUncertainError';
  }
}

export interface SubmitResult {
  /** 予約完了の画面のスクリーンショット */
  screenshot: string;
  /** 予約完了の画面の文字（1 行ずつ） */
  lines: string[];
  /** その中の、支払期限などに触れた行 */
  dueLines: string[];
}

/** 確定を押したあとの、確認のモーダルを待つ・結果の画面を待つ時間 */
const SUBMIT_WAIT_MS = 90_000;

/**
 * 料金確認（yoyaku/ShinseiEntry.cgi）。
 * read は画面を読むだけ。agreeAndSubmit は予約を確定する唯一の処理で、book.ts の 1 か所（--submit が付き、
 * 希望と全項目が一致し、--max の範囲内のとき）からしか呼ばない（tests/book.test.ts で固定している）。
 * 「付帯予約ボタン」は、どこにも押す処理が無い。
 */
export class ConfirmPage extends BasePage {
  async read(): Promise<RawConfirm | null> {
    return (await this.page.evaluate(EXTRACT_CONFIRM_JS)) as RawConfirm | null;
  }

  /**
   * 利用規約にチェックを付け、確定ボタンを 1 回だけ押す。確定を押す前の失敗は、通常のエラー（やり直せる）。
   * 押したあとの失敗は、すべて SubmitUncertainError（やり直さない）。
   */
  async agreeAndSubmit(): Promise<SubmitResult> {
    await this.session.assertScreen('料金確認');
    await this.session.pause();
    await this.page.locator('#img_chkRiyoKiyaku').click();
    if ((await this.page.locator('#chkRiyoKiyaku').inputValue()) !== 'true') {
      throw new Error('利用規約のチェックが付きませんでした。確定は押していません。');
    }

    // ここから先は、確定を押す。押したあとは、やり直さない
    await this.session.pause();
    await this.page.evaluate('window.__itaMarker = 1');
    this.session.log('確定ボタンを押します');
    await this.page.getByRole('link', { name: '確定ボタン' }).click();
    try {
      return await this.afterSubmit();
    } catch (e) {
      if (e instanceof SubmitUncertainError) throw e;
      await this.session.record('確定後の異常').catch(() => {});
      throw new SubmitUncertainError(`確定ボタンは押しました。予約が入ったかを、予約照会・取消で確かめてください（二重に押さないこと）。原因: ${(e as Error).message}`);
    }
  }

  /** 確定を押したあと。確認のモーダルが出れば、確定の確認と読めるときだけ OK を押す。予約完了の画面になるのを待つ。 */
  private async afterSubmit(): Promise<SubmitResult> {
    const ok = this.page.getByRole('button', { name: 'OK', exact: true });
    const deadline = Date.now() + SUBMIT_WAIT_MS;
    let sawModal = false;
    for (;;) {
      // 画面が読み込み直されると、確定を押す前に置いた目印が消える。読み込み中の評価の失敗は、移動したとみなす
      if (await this.page.evaluate('!window.__itaMarker').catch(() => true)) break;
      if (!sawModal && (await ok.isVisible().catch(() => false))) {
        sawModal = true;
        const text = String(await this.page.evaluate("(document.body.innerText || '')").catch(() => ''));
        const at = text.indexOf('確認メッセージ');
        const message = (at >= 0 ? text.slice(at, at + 200) : text.slice(0, 200)).replace(/\s+/g, ' ').trim();
        await this.session.record('確定の確認モーダル').catch(() => {});
        this.session.log(`モーダル: ${message}`);
        // 確定の確認（「…確定します。よろしいですか？」の類）と読めるときだけ OK を押す。ほかの文面は、押さずに止まる
        if (!/確定|よろしいですか/.test(message)) {
          throw new SubmitUncertainError(`確定ボタンのあとに、想定と違う確認メッセージが出ました。OK は押していません。画面を確かめてください: ${message}`);
        }
        await ok.click();
      }
      if (Date.now() > deadline) throw new SubmitUncertainError('確定ボタンのあと、画面が移りませんでした。');
      await sleep(250);
    }
    await this.page.waitForLoadState('load');
    await this.session.guard('予約完了');
    await this.session.assertScreen('予約完了');
    const screenshot = await this.session.record('予約完了');
    const text = String(await this.page.evaluate("((document.querySelector('#mmaincolumn') || document.body).innerText || '')"));
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return { screenshot, lines, dueLines: lines.filter((l) => /期限|までに|お支払|納付|入金/.test(l)) };
  }
}
