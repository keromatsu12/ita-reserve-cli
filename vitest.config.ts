import { defineConfig } from 'vitest/config';

// ブラウザ（Chromium）を起動するテストがあるので、起動が遅いときのためにタイムアウトを長めにする
export default defineConfig({
  test: { testTimeout: 30_000, hookTimeout: 30_000 },
});
