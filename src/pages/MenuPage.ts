import { BasePage } from './BasePage.ts';

/** 照会方法選択その 1（menu/Menu.cgi）。左のメニューの「空き照会・予約」を押す。 */
export class MenuPage extends BasePage {
  async openYoyaku() {
    await this.session.go('照会方法選択-2', () => this.page.getByRole('link', { name: '空き照会・予約', exact: true }).first().click(), /\/menu\/MenuLookup\.cgi/);
  }
}
