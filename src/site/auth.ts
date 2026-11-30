import type { Credentials } from '../credentials.ts';
import { LoginPage } from '../pages/LoginPage.ts';
import { MenuPage } from '../pages/MenuPage.ts';
import { ProcessSelectPage } from '../pages/ProcessSelectPage.ts';
import type { Session } from './session.ts';

/**
 * 入り方。guest = ゲストログイン。login = ログイン（creds があればフォームから、null なら利用者がブラウザで手で）。
 * 手でのログインは、headed のブラウザが要る。
 */
export type AuthMode = { kind: 'guest' } | { kind: 'login'; creds: Credentials | null };

/** 入口から、ログイン（またはゲストログイン）して、処理選択の画面まで進める。 */
export async function signIn(session: Session, auth: AuthMode): Promise<void> {
  const login = await LoginPage.open(session);
  if (auth.kind === 'guest') await login.guestLogin();
  else if (auth.creds) await login.login(auth.creds);
  else await login.waitManual();
}

/** 処理選択から、照会方法選択（MenuLookup.cgi）まで進める。--at では、ここから時刻に始める。 */
export async function openYoyakuMenu(session: Session): Promise<void> {
  await new ProcessSelectPage(session).openYoyaku();
  await new MenuPage(session).openYoyaku();
}

/** 入口から、照会方法選択（MenuLookup.cgi）まで進める。 */
export async function openYoyaku(session: Session, auth: AuthMode): Promise<void> {
  await signIn(session, auth);
  await openYoyakuMenu(session);
}
