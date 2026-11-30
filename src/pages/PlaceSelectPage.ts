import { BasePage } from './BasePage.ts';

/** 施設絞り込み（場所選択）（yoyaku/ShishuSelect.cgi）。例: 地域センター */
export class PlaceSelectPage extends BasePage {
  async choose(place: string) {
    await this.session.go('部屋選択', () => this.row(place).click(), /\/yoyaku\/LocationSelect\.cgi/);
  }
}
