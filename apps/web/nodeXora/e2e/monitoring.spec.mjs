import { test as base, expect } from '@playwright/test';

const test = base.extend({
  audit: [
    async ({ page, context, baseURL }, use) => {
      const errors = [],
        gets = [],
        frames = [],
        sockets = [];
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== baseURL) {
          errors.push('External HTTP ' + url.origin);
          return route.abort();
        }
        if (url.pathname.startsWith('/api/')) gets.push(url.pathname);
        return route.continue();
      });
      await context.addInitScript(
        (expected) => {
          const Native = window.WebSocket;
          window.WebSocket = new Proxy(Native, {
            construct(target, args) {
              if (new URL(args[0], location.href).href !== expected) {
                console.error('Unexpected WS destination');
                throw new Error('Unexpected WS destination');
              }
              return new target(...args);
            },
          });
        },
        baseURL.replace('http:', 'ws:') + '/api/v1/ws',
      );
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('websocket', (socket) => {
        sockets.push(socket.url());
        socket.on('framereceived', ({ payload }) => frames.push(JSON.parse(payload)));
      });
      await use({ gets, sockets, frames, errors });
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

test('direct Routes entry, filters, manual refresh and persisted pause', async ({
  page,
  audit,
}) => {
  const getCount = () => audit.gets.filter((p) => p === '/api/v1/routing/routes').length;
  await page.goto('/routes');
  await expect(page.getByText('Live updates', { exact: true })).toBeVisible();
  await expect(page.getByText(/Demo data/)).toBeVisible();
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await page.getByRole('button', { name: /IPv6 routes/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('2001:db8');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows).toHaveCount(2);
  await page.getByRole('combobox').selectOption('10');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(() => audit.frames.some((m) => m.type === 'unsubscribed')).toBe(true);
  expect(getCount()).toBe(1);
  await Promise.all([
    page.waitForResponse('**/api/v1/routing/routes'),
    page.getByRole('button', { name: 'Refresh now' }).click(),
  ]);
  expect(getCount()).toBe(2);
  await page.locator('nav a[href="/settings"]').click();
  await expect(page.getByRole('heading', { name: 'Monitoring' })).toBeVisible();
  await page.locator('nav a[href="/routes"]').click();
  await expect(rows).toHaveCount(2);
  await page.reload();
  await expect(rows).toHaveCount(2);
  expect(audit.sockets).toHaveLength(1);
  await page.getByRole('button', { name: /Resume.*10 s/ }).click();
  await expect(page.getByText('Live updates', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox')).toHaveValue('10');
  expect(getCount()).toBe(4);
  expect(audit.sockets).toHaveLength(2);
  console.log(
    'Routes GET',
    getCount(),
    'API GET',
    audit.gets.length,
    'WS opened',
    audit.sockets.length,
  );
});

for (const [path, topic, label] of [
  ['routes', 'routing.routes', '2001:db8'],
  ['firewall', 'network.connections', '8080'],
  ['storage', 'system.disks', '25.0%'],
]) {
  test('Fastify snapshot and update reach ' + path, async ({ page, audit }) => {
    await page.goto('/' + path);
    await expect(page.locator('main')).toContainText(label);
    await expect(page.locator('header')).toContainText('mock-host');
    await expect(page.getByText('Live updates', { exact: true })).toBeVisible();
    const stamp = page.locator('.data-line small').first();
    const first = await stamp.textContent();
    await expect
      .poll(() => audit.frames.some((m) => m.topic === topic && m.type === 'update'), {
        timeout: 22000,
      })
      .toBe(true);
    await expect(stamp).not.toHaveText(first);
    const snapshot = audit.frames.find((m) => m.type === 'snapshot' && m.topic === topic);
    const update = audit.frames.find((m) => m.type === 'update' && m.topic === topic);
    expect(snapshot.data.source).toBe('mock');
    expect(update.sequence).toBeGreaterThan(snapshot.sequence);
    expect(update.streamId).toBe(snapshot.streamId);
    expect(audit.sockets).toHaveLength(1);
    expect(audit.gets).toHaveLength(3);
  });
}

test('invalid resource is rejected, empty, stale and denied states are distinct', async ({
  page,
  baseURL,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  let mode = 'invalid';
  await page.route(baseURL + '/api/v1/routing/routes', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 });
    const body = await response.json();
    if (mode === 'invalid') body.data.data.routes = [{ destination: 'bad' }];
    if (mode === 'empty') body.data.data.routes = [];
    if (mode === 'stale') body.data.quality = 'stale';
    if (mode === 'denied')
      Object.assign(body.data, {
        quality: 'permission_denied',
        data: null,
        reason: 'PERMISSION_DENIED',
      });
    await route.fulfill({ response, json: body });
  });
  await page.goto('/routes');
  await expect(page.getByRole('alert')).toContainText('Refresh failed');
  for (const [next, text] of [
    ['empty', 'No matching'],
    ['stale', 'Last known values'],
    ['denied', 'Access denied'],
  ]) {
    mode = next;
    await page.getByRole('button', { name: 'Refresh now' }).click();
    await expect(page.locator('main')).toContainText(text);
  }
});
