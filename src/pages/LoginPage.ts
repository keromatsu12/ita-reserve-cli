import type { Credentials } from '../credentials.ts';
import { LOGGED_IN_JS } from '../login.ts';
import { LoginError, type Session } from '../site/session.ts';
import { BasePage } from './BasePage.ts';

/** ログイン画面（menu/Welcome.cgi）。ゲストログインと、ログイン（フォーム／手で）を受け持つ。 */
export class LoginPage extends BasePage {
  static readonly url = /\/menu\/Welcome\.cgi/;

  static async open(session: Session): Promise<LoginPage> {
    await session.pause();
    await session.page.goto(session.site.baseUrl, { waitUntil: 'load' });
    await session.page.waitForURL(LoginPage.url);
    await session.guard('ログイン');
    await session.record('ログイン'); // 入力の前に記録する（入力した値を画面に残さない）
    return new LoginPage(session);
  }

  /** 「空き照会のみのかたはこちら」→ 処理選択 */
  async guestLogin() {
    await this.session.go('処理選択', () => this.page.getByRole('link', { name: /空き照会のみ/ }).click(), /\/menu\/Login\.cgi/);
  }

  /**
   * .env の値で、ログインフォームから入る。値は画面・ログに出さない。
   * 失敗したら、やり直さずに止まる（失敗を重ねてロックされないように）。
   */
  async login(creds: Credentials) {
    await this.session.pause();
    await this.page.fill('#txtRiyoshaCode', creds.userId);
    await this.page.fill('#txtPassWord', creds.password);
    await this.session.pause();
    await this.page.evaluate('window.__itaMarker = 1');
    await this.page.getByRole('link', { name: 'ログインボタン' }).click();
    await this.page.waitForFunction('!window.__itaMarker', undefined, { timeout: 30000 });
    await this.page.waitForLoadState('load');
    await this.session.guard('ログイン後');
    if (!(await this.page.evaluate(LOGGED_IN_JS))) {
      await this.session.record('ログイン失敗');
      throw new LoginError('ログインできませんでした（利用者番号かパスワードが違う可能性があります）。失敗を重ねないよう、やり直さずに止まります。.env を確かめてください。');
    }
    await this.session.record('処理選択');
  }

  /** 利用者がブラウザで手でログインするのを待つ（headed のとき）。 */
  async waitManual(minutes = 10) {
    console.error('ブラウザでログインしてください（利用者番号とパスワードは、ブラウザの画面に入れます）。待っています…');
    try {
      await this.page.waitForFunction(LOGGED_IN_JS, undefined, { timeout: minutes * 60_000, polling: 1000 });
    } catch {
      throw new LoginError(`ログインを ${minutes} 分待ちましたが、ログイン後の画面になりませんでした。`);
    }
    await this.page.waitForLoadState('load');
    await this.session.guard('ログイン後');
    await this.session.record('処理選択');
  }
}
