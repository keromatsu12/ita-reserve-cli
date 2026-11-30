import { BasePage } from './BasePage.ts';
import { type Calendar, EXTRACT_CALENDAR_JS, type CellPosition, type RawCalendar, interpretCalendar } from '../calendar.ts';
import type { Session } from '../site/session.ts';

/**
 * 表の中の位置（施設の何番目・時間帯の何行目・日付の何列目）にある、申込める「空」のマス（input type=image）に印を付ける。
 * 表の歩き方は EXTRACT_CALENDAR_JS と同じ（施設は td.facmds、時間帯の行は td.facmdstime）。見つかれば true。
 */
function markCellJs(pos: CellPosition): string {
  return String.raw`((fi, si, col) => {
    document.querySelectorAll('[data-ita-target]').forEach((e) => e.removeAttribute('data-ita-target'));
    const first = document.querySelector('p.day');
    if (!first) return false;
    const table = first.closest('table');
    let f = -1;
    let s = -1;
    for (const tr of table.rows) {
      if (tr.querySelector('p.day')) continue;
      if (tr.querySelector('td.facmds')) { f++; s = -1; }
      const time = tr.querySelector('td.facmdstime');
      if (!time) continue;
      s++;
      if (f === fi && s === si) {
        const cells = [...tr.querySelectorAll('td')].filter((c) => c !== time && !c.classList.contains('facmds'));
        const input = cells[col] && cells[col].querySelector('input[type=image]');
        if (!input) return false;
        input.setAttribute('data-ita-target', '1');
        return true;
      }
    }
    return false;
  })(${pos.facility}, ${pos.slot}, ${pos.col})`;
}

/**
 * カレンダー（予約対象区分選択）（yoyaku/ShisetsuSelect.cgi → 表示後は CalendarStatusSelect.cgi）。
 * loggedIn のときは、表示を変えると出る確認のモーダル（選択済みの区分はリセットされます）に OK を押す。
 */
export class CalendarPage extends BasePage {
  constructor(session: Session, private readonly loggedIn = false) {
    super(session);
  }

  /** 表示開始日の年の選択肢（調査した日は今年と来年）。 */
  async availableYears(): Promise<string[]> {
    return this.page.locator('#optYear option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  }

  /** 表示開始日を決め、31 日表示にして「表示」を押す。表示開始日から 31 日分が出る。 */
  async show(start: string) {
    const [y, m, d] = start.split('-');
    await this.session.go(
      `カレンダー-${start}`,
      async () => {
        await this.page.selectOption('#optYear', y);
        await this.page.selectOption('#optMonth', m);
        await this.page.selectOption('#optDay', d);
        await this.page.getByRole('link', { name: /31日表示/ }).click();
        await this.page.getByRole('link', { name: '表示ボタン' }).click();
        if (this.loggedIn) {
          // 確認のモーダル。OK は選択のリセットで、予約ではない
          const ok = this.page.getByRole('button', { name: 'OK', exact: true });
          await ok.waitFor({ state: 'visible', timeout: 5000 }).then(() => ok.click()).catch(() => this.session.log('確認のモーダルは出ませんでした'));
        }
      },
      /\/yoyaku\/CalendarStatusSelect\.cgi/,
    );
  }

  /** 今出ている表を読む。 */
  async readRaw(): Promise<RawCalendar> {
    const raw = (await this.page.evaluate(EXTRACT_CALENDAR_JS)) as RawCalendar | null;
    if (!raw) throw new Error('カレンダーの表が見つかりません');
    return raw;
  }

  async read(start: string): Promise<Calendar> {
    return interpretCalendar(await this.readRaw(), start);
  }

  /**
   * 申込める「空」のマスを押して選ぶ。押すとページ内で「選択しています」に変わるだけで、サーバーには送られない。
   * 選べたら true。押したあと、そのマスの alt が「選択しています」になったことを確かめる。
   */
  async select(pos: CellPosition): Promise<boolean> {
    if (!(await this.page.evaluate(markCellJs(pos)))) return false;
    const cell = this.page.locator('[data-ita-target]');
    await cell.click();
    await this.session.pause();
    return (await cell.getAttribute('alt')) === '選択しています';
  }

  /** 「選択しています」のマスの数。 */
  async selectedCount(): Promise<number> {
    return this.page.locator('input[type=image][alt="選択しています"]').count();
  }

  /** 「次に進む」→ 申込内容入力。選んだ区分をサーバーに送る（予約ではない。進行表示で、予約完了は 2 画面先）。 */
  async next() {
    await this.session.go('申込内容入力', () => this.page.getByRole('link', { name: '次に進むボタン' }).first().click(), /\/yoyaku\/CalendarStatusSelect\.cgi/);
    await this.session.assertScreen('申込内容入力');
  }
}
