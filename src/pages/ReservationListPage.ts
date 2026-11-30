import { EXTRACT_RESERVATION_ROWS_JS, type ReservationRow, parseReservationRow } from '../reservations.ts';
import { BasePage } from './BasePage.ts';

/** 予約一覧照会（yoyaku/RiyoshaYoyakuList.cgi）。日付の昇順に、20 件ずつのページ。 */
export class ReservationListPage extends BasePage {
  async readPage(): Promise<ReservationRow[]> {
    const texts = (await this.page.evaluate(EXTRACT_RESERVATION_ROWS_JS)) as string[];
    return texts.map(parseReservationRow).filter((r): r is ReservationRow => r !== null);
  }

  /**
   * 利用日が untilDate を過ぎるか、次のページが無くなるまで読む。読んだ行と、読んだページ数を返す。
   * 予約を確かめるための読み取りで、一覧の行は押さない。
   */
  async readUntil(untilDate: string, maxPages = 12): Promise<{ rows: ReservationRow[]; pages: number }> {
    const rows: ReservationRow[] = [];
    let pages = 0;
    for (; pages < maxPages; ) {
      const here = await this.readPage();
      pages++;
      rows.push(...here);
      if (!here.length || here[here.length - 1].date > untilDate) break;
      const next = this.page.getByRole('link', { name: '次のページボタン' });
      if (!(await next.count())) break;
      await this.session.go(`予約一覧照会-p${pages + 1}`, () => next.first().click(), /\.cgi/);
      await this.session.assertScreen('予約一覧照会');
    }
    return { rows, pages };
  }
}
