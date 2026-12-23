import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { deploymentTarget } from '../../../api/deployment/target.mjs';

const origin = 'http://' + deploymentTarget().host;
const build = fileURLToPath(new URL('../dist/nodeXora/browser/', import.meta.url));
const routes = [
  'dashboard',
  'network',
  'routes',
  'services',
  'firewall',
  'logs',
  'storage',
  'settings',
];

async function get(path, status = 200) {
  const result = await fetch(origin + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(result.status, status, path);
  return result;
}
const index = readFileSync(join(build, 'index.html'));
for (const path of ['/', '/index.html', ...routes.map((name) => '/' + name)]) {
  const response = await get(path);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(index), 'Unexpected shell ' + path);
}
for (const entry of readdirSync(build, { withFileTypes: true, recursive: true })) {
  if (!entry.isFile() || entry.name === 'index.html') continue;
  const local = join(entry.parentPath, entry.name);
  const path = '/' + relative(build, local).split(sep).join('/');
  const response = await get(path);
  if (/-[\w-]+\.(js|css)$/.test(path))
    assert.match(response.headers.get('cache-control') ?? '', /immutable/);
  assert.ok(
    Buffer.from(await response.arrayBuffer()).equals(readFileSync(local)),
    'Different asset ' + path,
  );
}
await get('/chunk-MISSING.js', 404);
assert.match(
  (await get('/api/v1/missing-web-check', 404)).headers.get('content-type'),
  /application\/json/,
);
assert.equal((await (await get('/api/v1/health')).json()).data.status, 'ok');
assert.equal((await (await get('/api/v1/system/info')).json()).data.source, 'linux');
const now = Date.now();
const query = new URLSearchParams({
  series: 'cpu',
  from: new Date(now - 60000).toISOString(),
  to: new Date(now).toISOString(),
  resolutionSeconds: '2',
});
assert.ok(
  (await (await get('/api/v1/metrics/history?' + query)).json()).data.series.some(
    (s) => s.name === 'cpu',
  ),
);
assert.ok(Array.isArray((await (await get('/api/v1/logs?limit=1')).json()).data.entries));
console.log('Shell, assets, caching, API routing, Linux, history and journal passed');

const browser = await chromium.launch({
  channel: process.env.NX_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chromium'),
});
try {
  const page = await browser.newPage({ viewport: { width: 1672, height: 941 } });
  const errors = [];
  page.on('pageerror', () => errors.push('pageerror'));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console');
  });
  // Close only this test tab's socket to exercise the real reconnect logic.
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        window.testSocket = this;
      }
    };
  });
  let subscriptions = [];
  page.on('websocket', (socket) => {
    socket.on('framereceived', ({ payload }) => {
      const m = JSON.parse(payload);
      if (m.type === 'subscribed') subscriptions.push([m.topic, m.intervalSeconds]);
    });
  });
  for (const route of routes) {
    const count = route === 'settings' ? 0 : route === 'network' ? 3 : 1;
    for (const reload of [false, true]) {
      subscriptions = [];
      if (reload) await page.reload();
      else await page.goto(origin + '/' + route);
      const main = page.locator('main');
      await expect(main.locator('h1')).toBeVisible();
      await expect(page.locator('header')).toContainText('HTTP ok');
      if (count) await expect.poll(() => subscriptions.length).toBe(count);
      if (route === 'logs') await expect(main.locator('.switch [role=status]')).toHaveText('Live');
      else if (route !== 'settings')
        await expect(main.locator('.data-line')).toContainText('Linux');
      await expect(main.getByRole('alert')).toHaveCount(0);
      await expect(main).not.toContainText(/Demo data|Preview · Sample data/);
      for (const width of [320, 390, 820, 1672]) {
        await page.setViewportSize({ width, height: 941 });
        await page.evaluate(() => document.fonts.ready);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
          route + ' at ' + width,
        );
      }
      assert.equal(subscriptions.length, count);
    }
    const main = page.locator('main');
    const button = (name) => main.getByRole('button', { name, exact: true });
    switch (route) {
      case 'dashboard':
        await button('CPU history').press('Enter');
        await expect(main.locator('app-metric-history')).toBeVisible();
        break;
      case 'network':
        await main.getByRole('link', { name: /View Routes/ }).click();
        await expect(page).toHaveURL(/\/routes(\?|$)/);
        break;
      case 'routes':
        await main.getByRole('button', { name: /IPv6 routes/ }).click();
        await expect(button('Clear filters')).toBeVisible();
        break;
      case 'services':
        await button('Table').click();
        await expect(button('Table')).toHaveAttribute('aria-pressed', 'true');
        break;
      case 'firewall':
        await main.getByRole('searchbox').fill('127.0.0.1');
        await expect(main.getByRole('searchbox')).toHaveValue('127.0.0.1');
        break;
      case 'logs':
        await button('Log Explorer').click();
        await expect(main.getByLabel('Since (local)')).toBeVisible();
        break;
      case 'storage':
        await button('Mount details for /').press('Enter');
        await expect(main.locator('#mount-details')).toBeVisible();
        break;
      case 'settings':
        await button('Monitoring').click();
        await expect(main.getByRole('group', { name: 'Refresh interval' })).toBeVisible();
        break;
    }
    console.log(route, 'direct entry, reload and interaction passed');
  }
  subscriptions = [];
  await page.goto(origin + '/routes');
  const selector = page.locator('app-resource-header select');
  await selector.selectOption('10');
  const subscribed = () =>
    subscriptions.filter(([topic, seconds]) => topic === 'routing.routes' && seconds === 10).length;
  await expect.poll(subscribed).toBe(1);
  await page.evaluate(() => window.testSocket.close());
  await expect.poll(subscribed, { timeout: 10000 }).toBe(2);
  await expect(page.locator('header')).toContainText('Live');
  await page.reload();
  await expect(selector).toHaveValue('10');
  assert.deepEqual(errors, []);
  console.log('Interval, reconnect and clean console passed');
} finally {
  await browser.close();
}
