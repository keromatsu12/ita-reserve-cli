import { BasePage } from './BasePage.ts';

/** 施設絞り込み（種類選択）（yoyaku/QueryMethodSelect.cgi）。例: 地域センター・集会所・アクト・区民館 */
export class TypeSelectPage extends BasePage {
  async choose(type: string) {
    await this.session.go('場所選択', () => this.row(type).click(), /\/yoyaku\/ShishuSelect\.cgi/);
  }
}
