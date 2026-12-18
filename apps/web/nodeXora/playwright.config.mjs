import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:43102';
export default defineConfig({
  testDir: './e2e',
  outputDir: './tmp/playwright',
  workers: 1,
  timeout: 60000,
  expect: { timeout: 12000 },
  use: {
    baseURL,
    channel: process.env.NX_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chromium'),
    serviceWorkers: 'block',
  },
  webServer: [
    {
      command: 'node --import tsx tests/web-mock.mjs',
      cwd: '../../api',
      port: 43101,
      reuseExistingServer: false,
    },
    {
      command: 'node node_modules/@angular/cli/bin/ng.js serve --configuration mock',
      url: baseURL,
      reuseExistingServer: false,
      env: { NG_CLI_ANALYTICS: 'false' },
    },
  ],
});
