import { BasePage } from './BasePage.ts';

/** 処理選択（menu/Login.cgi）。本文の「空き照会・予約」のリンクを押す。 */
export class ProcessSelectPage extends BasePage {
  async openYoyaku() {
    await this.session.go('照会方法選択-1', () => this.page.getByRole('link', { name: /空き照会・予約/ }).first().click(), /\/menu\/Menu\.cgi/);
  }
}
