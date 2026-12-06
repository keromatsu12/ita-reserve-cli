import { NoRetryError } from '../site/session.ts';
import { norm } from '../util.ts';
import { BasePage } from './BasePage.ts';

export interface ApplyValues {
  purpose: string;
  content: string;
  genre: string;
  attendees: number;
  /** 音の調整（第１・第２に分かれるホールだけにある必須の欄）。選択肢の文字の一部（例: 大きな音を出す）。空なら、欄が出たら止まる */
  sound: string;
}

/** 申込入力（申込内容入力）（yoyaku/CalendarStatusSelect.cgi）。選んだ全部の枠に共通の、1 組の入力欄。 */
export class ApplyInputPage extends BasePage {
  async fill(v: ApplyValues) {
    await this.session.pause();
    await this.page.selectOption('select[name=cmbRiyoMokuteki]', { label: v.purpose });
    if (v.content) await this.page.fill('input[name=txtGyojiNaiyo]', v.content);
    if (v.genre) await this.page.selectOption('select[name=cmbGenreSmall]', { label: v.genre });
    await this.page.fill('input[name=txtNyujoCount]', String(v.attendees));
    await this.fillSound(v.sound);
  }

  /** 音の調整の欄（select#cmbOtomore）。欄が無い部屋では何もしない。決まっていなければ、推測で選ばずに止まる。 */
  private async fillSound(sound: string) {
    const select = this.page.locator('select[name=cmbOtomore]');
    if (!(await select.count())) return;
    const labels = await select.locator('option').allTextContents();
    const choices = labels.filter((l) => !l.includes('選択してください'));
    if (!sound) {
      throw new NoRetryError(`この部屋には「音の調整」の欄があります。config/site.yaml の application.sound に、選択肢（${choices.map((c) => c.trim()).join('／')}）のどれかを書いてください`);
    }
    const hit = choices.filter((l) => norm(l).includes(norm(sound)));
    if (hit.length !== 1) throw new NoRetryError(`音の調整「${sound}」に合う選択肢が ${hit.length} 件です（選択肢: ${choices.map((c) => c.trim()).join('／')}）`);
    await select.selectOption({ label: hit[0] });
  }

  /** 「次に進む」→ 料金確認（ここで予約は確定しない。確定は料金確認の「確定ボタン」）。 */
  async next() {
    try {
      await this.session.go('料金確認', () => this.page.getByRole('link', { name: '次に進むボタン' }).first().click(), /\/yoyaku\/ShinseiEntry\.cgi/);
    } catch (e) {
      await this.stopIfRejected();
      // 画面が移らなかったが、入力をはじくメッセージも無い（通信の失敗など）。やり直してよい
      const text = await this.page.evaluate("(document.body.innerText || '').slice(0, 400)").catch(() => '');
      await this.session.record('申込入力で止まった').catch(() => {});
      throw new Error(`申込入力から進めませんでした。画面の文字: ${String(text).replace(/\s+/g, ' ')}（${(e as Error).message}）`);
    }
    // URL は料金確認に移っても、入力の不備のときは申込内容入力の画面がメッセージつきで出る（2026-12-06、音の調整が空のとき）
    await this.stopIfRejected();
    await this.session.assertScreen('料金確認');
  }

  /** 申込内容入力の画面に、入力をはじくメッセージが出ていたら、やり直さずに止める（同じ入力では何度やっても進めない）。 */
  private async stopIfRejected() {
    if (!(await this.page.title()).includes('（申込内容入力）')) return;
    const message = inputMessageOf(String(await this.page.evaluate("document.body.innerText || ''").catch(() => '')));
    if (!message) return;
    await this.session.record('申込入力で止まった').catch(() => {});
    throw new NoRetryError(`申込入力ではじかれました（サイトのメッセージ: ${message}）。設定か入力を直してから、もう一度実行してください。やり直しはしていません`);
  }
}

/**
 * 申込内容入力の画面の文字から、入力をはじくメッセージを取り出す。無ければ空文字。
 * 画面では「●メッセージ」の見出しのあとに出て、そのあとに進行表示（照会方法選択 …）が続く。
 */
export function inputMessageOf(text: string): string {
  const m = /●メッセージ\s*([\s\S]*?)\s*照会方法選択/.exec(text);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}
