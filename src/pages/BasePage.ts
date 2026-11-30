import type { Page } from 'playwright';
import type { Session } from '../site/session.ts';

/** 画面ごとの page object の土台。画面の要素は、表示される文言・alt・role で探す。 */
export abstract class BasePage {
  protected readonly page: Page;
  constructor(protected readonly session: Session) {
    this.page = session.page;
  }

  /** 表の行（<tr onclick>）。行の中のセルの文字が、そのままの行を探す。 */
  protected row(cellText: string) {
    return this.page.locator('tr', { has: this.page.getByRole('cell', { name: cellText, exact: true }) });
  }
}
