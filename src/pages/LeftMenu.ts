import { BasePage } from './BasePage.ts';

/**
 * ログイン後の画面の左メニュー（空き照会・予約／予約照会・取消／ログアウト など）。
 * 途中の画面から押すと、その申込は放棄になる（確定していなければ、何も残らない）。
 */
export class LeftMenu extends BasePage {
  private link(name: string) {
    return this.page.getByRole('link', { name, exact: true }).first();
  }

  /** 「空き照会・予約」→ 照会方法選択（MenuLookup.cgi）。Menu.cgi に着いたら、もう一度押す。 */
  async openYoyaku() {
    await this.session.go('照会方法選択(左メニュー)', () => this.link('空き照会・予約').click(), /\/menu\/(Menu|MenuLookup)\.cgi/);
    if (/\/menu\/Menu\.cgi/.test(this.page.url())) {
      await this.session.go('照会方法選択', () => this.link('空き照会・予約').click(), /\/menu\/MenuLookup\.cgi/);
    }
  }

  /** 「予約照会・取消」→ 予約一覧照会 */
  async openReservations() {
    // 一覧の URL は yoyaku/RiyoshaYoyakuList.cgi（段 C の調査では、移動の途中の URL を MenuLookup.cgi と記録していた）。URL は決めず、タイトルで確かめる
    await this.session.go('予約一覧照会', () => this.link('予約照会・取消').click(), /\.cgi/);
    await this.session.assertScreen('予約一覧照会');
  }

  /** 「ログアウト」。失敗しても続ける。 */
  async logout() {
    try {
      await this.session.pause();
      await this.link('ログアウト').click({ timeout: 5000 });
      await this.page.waitForURL(/\/menu\/Welcome\.cgi/, { timeout: 10000 });
    } catch {
      this.session.log('ログアウトできませんでした（続行）');
    }
  }
}
