import fs from 'node:fs';
import dotenv from 'dotenv';
import { fromRoot } from './config.ts';

export interface Credentials { userId: string; password: string }

/**
 * .env の ITA_USER_ID と ITA_PASSWORD を読む。無ければ null。
 * 値は、画面にもログにも出さない（エラーの文にも入れない）。
 */
export function loadCredentials(file = fromRoot('.env')): Credentials | null {
  if (!fs.existsSync(file)) return null;
  const env = dotenv.parse(fs.readFileSync(file));
  const userId = (env.ITA_USER_ID ?? '').trim();
  const password = env.ITA_PASSWORD ?? '';
  if (!userId || !password) return null;
  return { userId, password };
}
