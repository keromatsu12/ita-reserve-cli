import { BasePage } from './BasePage.ts';

/** 照会方法選択その 2（menu/MenuLookup.cgi）。「施設を指定する」の行を押す。 */
export class LookupMethodPage extends BasePage {
  async chooseFacility() {
    await this.session.go('種類選択', () => this.row('施設を指定する').click(), /\/yoyaku\/QueryMethodSelect\.cgi/);
  }
}
