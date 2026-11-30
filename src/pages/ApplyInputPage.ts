import { BasePage } from './BasePage.ts';

export interface ApplyValues {
  purpose: string;
  content: string;
  genre: string;
  attendees: number;
}

/** 申込入力（申込内容入力）（yoyaku/CalendarStatusSelect.cgi）。選んだ全部の枠に共通の、1 組の入力欄。 */
export class ApplyInputPage extends BasePage {
  async fill(v: ApplyValues) {
    await this.session.pause();
    await this.page.selectOption('select[name=cmbRiyoMokuteki]', { label: v.purpose });
    if (v.content) await this.page.fill('input[name=txtGyojiNaiyo]', v.content);
    if (v.genre) await this.page.selectOption('select[name=cmbGenreSmall]', { label: v.genre });
    await this.page.fill('input[name=txtNyujoCount]', String(v.attendees));
  }

  /** 「次に進む」→ 料金確認（ここで予約は確定しない。確定は料金確認の「確定ボタン」）。 */
  async next() {
    try {
      await this.session.go('料金確認', () => this.page.getByRole('link', { name: '次に進むボタン' }).first().click(), /\/yoyaku\/ShinseiEntry\.cgi/);
    } catch (e) {
      // 入力の不備のときは、画面にメッセージのモーダルが出て、画面が移らない
      const message = await this.page.evaluate("(document.body.innerText || '').slice(0, 400)").catch(() => '');
      await this.session.record('申込入力で止まった').catch(() => {});
      throw new Error(`申込入力から進めませんでした。画面の文字: ${String(message).replace(/\s+/g, ' ')}（${(e as Error).message}）`);
    }
    await this.session.assertScreen('料金確認');
  }
}
