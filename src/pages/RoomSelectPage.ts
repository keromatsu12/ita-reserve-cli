import { NoRetryError } from '../site/session.ts';
import { BasePage } from './BasePage.ts';

/**
 * 施設絞り込み（施設選択）（yoyaku/LocationSelect.cgi）。部屋の行を押すとチェックが付く。
 * チェック済みは行の中の画像が btn_check_o.png になる。
 */
export class RoomSelectPage extends BasePage {
  /** 部屋名のセルが、そのままの行を押してチェックを付ける。付いたことを確かめる。 */
  async select(rooms: string[]) {
    for (const room of rooms) {
      const row = this.row(room);
      // 設定の部屋名が画面と合わないのは、やり直しても直らない
      if ((await row.count()) !== 1) throw new NoRetryError(`部屋「${room}」の行が ${await row.count()} 件あります（1 件のはず）。config/facilities.yaml の room を確かめてください`);
      await row.click();
      await this.session.pause();
      if ((await row.locator('img[src*="btn_check_o"]').count()) !== 1) throw new Error(`部屋「${room}」にチェックが付きませんでした`);
    }
  }

  /** 「次に進む」→ カレンダー */
  async next() {
    await this.session.go('カレンダー', () => this.page.getByRole('link', { name: '次に進むボタン' }).first().click(), /\/yoyaku\/ShisetsuSelect\.cgi/);
  }
}
