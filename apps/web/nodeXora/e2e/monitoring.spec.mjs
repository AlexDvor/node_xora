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
        sockets.push(socket);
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
  await page.locator('app-resource-header').getByRole('combobox').selectOption('10');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(() => audit.frames.some((m) => m.type === 'unsubscribed')).toBe(true);
  expect(getCount()).toBe(1);
  await Promise.all([
    page.waitForResponse('**/api/v1/routing/routes'),
    page.getByRole('button', { name: 'Refresh now' }).click(),
  ]);
  expect(getCount()).toBe(2);
  await page.locator('nav a[href="/settings"]').click();
  await page.getByRole('button', { name: 'Monitoring', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Monitoring' })).toBeVisible();
  await page.locator('nav a[href="/routes"]').click();
  await expect(rows).toHaveCount(2);
  await page.reload();
  await expect(rows).toHaveCount(2);
  expect(audit.sockets).toHaveLength(1);
  await page.getByRole('button', { name: /Resume.*10 s/ }).click();
  await expect(page.getByText('Live updates', { exact: true })).toBeVisible();
  await expect(page.locator('app-resource-header').getByRole('combobox')).toHaveValue('10');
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

test('Storage separates reserve, range, missing I/O and a replacement device', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  let reads = 0;
  const gib = 1024 ** 3;
  await page.route('**/api/v1/system/disks', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const index = reads++;
    const changed = index >= 22;
    const status = index === 0 || index === 21 ? 'unavailable' : index === 22 ? 'warming_up' : 'ok';
    const sample = json.data;
    sample.sequence = 1000 + index;
    sample.collectedAt = new Date(Date.UTC(2026, 1, 1, 10, 0, index * 10)).toISOString();
    sample.data = {
      device: changed ? '/dev/test2' : '/dev/test1',
      blockDevice: changed ? 'test2' : 'test1',
      model: 'Demo volume',
      filesystem: 'ext4',
      mountPoint: '/',
      readOnly: changed,
      totalBytes: 240 * gib,
      usedBytes: 96 * gib,
      freeBytes: 144 * gib,
      availableBytes: 132 * gib,
      usedPercent: 40,
      io: {
        status,
        windowSeconds: status === 'ok' ? 10 : null,
        readBytesPerSecond:
          status === 'ok'
            ? (changed ? 0 : Math.round(65 + 30 * Math.sin(index) + index * 2)) * 1024 ** 2
            : null,
        writeBytesPerSecond:
          status === 'ok' ? Math.round(24 + 15 * Math.cos(index)) * 1024 ** 2 : null,
      },
    };
    await route.fulfill({ response, json });
  });
  await page.goto('/storage');
  const main = page.locator('app-storage');
  await expect(main).toContainText('Current I/O unavailable');
  await expect(main).not.toContainText('Healthy');
  await expect(main.locator('tbody td').nth(5)).toHaveText('144 GiB');
  await expect(main.locator('tbody td').nth(6)).toHaveText('132 GiB');
  await page.getByRole('button', { name: 'Mount details for /' }).press('Enter');
  await expect(page.locator('#mount-details')).toContainText('12 GiB');
  await expect(page.locator('#mount-details')).toContainText('test1');
  const view = (name) => main.getByRole('button', { name, exact: true }).click();
  await expect(main.locator('.ring')).toContainText('40.0%');
  await view('Filesystems');
  const filter = main.getByRole('searchbox', { name: 'Filter mounts' });
  await filter.fill('unknown');
  await expect(main.locator('#mount-details')).toHaveCount(0);
  await view('Clear filter');
  await filter.fill('EXT4');
  await view('test1 →');
  await expect(main).toContainText('Demo volume');
  await view('View disk I/O');
  await expect(main).toContainText('Current I/O unavailable');
  await page.goBack();
  await view('View mount');
  await expect(main.locator('#mount-details')).toBeVisible();
  await view('Overview');
  expect(reads).toBe(1);
  const refresh = async () => {
    const next = reads + 1;
    await page.getByRole('button', { name: 'Refresh now' }).click();
    await expect.poll(() => reads).toBe(next);
    await expect(page.getByRole('button', { name: 'Refresh now' })).toBeEnabled();
  };
  for (let i = 1; i <= 20; i++) {
    await refresh();
    await expect(main.locator('.peaks')).toContainText(i + ' sample');
  }
  const selectRange = async (minutes) =>
    page.getByRole('button', { name: minutes + ' min', exact: true }).click();
  await selectRange(1);
  await expect(main.locator('.peaks')).toContainText('7 samples');
  const slider = page.getByRole('slider', { name: 'Inspect disk readings' });
  await slider.press('Home');
  await expect(slider).toHaveValue('0');
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('1');
  await selectRange(5);
  await expect(main.locator('.peaks')).toContainText('20 samples');
  expect(reads).toBe(21);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 941 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({
      path: 'tmp/design-system/storage-populated-' + width + '.png',
      fullPage: true,
    });
  }
  await refresh();
  await expect(main).toContainText('Showing earlier readings');
  await expect(main.locator('app-disk-chart')).toBeHidden();
  await view('Show chart');
  await expect(main.locator('app-disk-chart')).toBeVisible();
  await refresh();
  await expect(main).toContainText('Waiting for the next measurement');
  await expect(main).toContainText('Read only');
  await expect(main.locator('app-disk-chart')).toHaveCount(0);
  await expect(page.locator('#mount-details')).toContainText('test2');
  await refresh();
  await expect(main.locator('.peaks')).toContainText('1 sample');
  await expect(main.locator('.legend')).toContainText('Read 0 B/s');
  expect(audit.sockets).toHaveLength(0);
  expect(audit.gets.some((p) => p.endsWith('/metrics/history'))).toBe(false);
});

test('Storage releases the socket and uses the new Settings interval on return', async ({
  page,
  audit,
}) => {
  await page.goto('/storage');
  const live = page.getByText('Live updates', { exact: true });
  await expect(live).toBeVisible();
  const closed = audit.sockets[0].waitForEvent('close');
  await page.locator('nav a[href="/settings"]').click();
  await closed;
  await page.getByRole('button', { name: 'Monitoring', exact: true }).click();
  await page
    .getByRole('group', { name: 'Refresh interval' })
    .getByRole('button', { name: '2 s', exact: true })
    .click();
  expect(audit.sockets).toHaveLength(1);
  await page.locator('nav a[href="/storage"]').click();
  await expect(live).toBeVisible();
  expect(audit.frames.filter((m) => m.type === 'subscribed').map((m) => m.intervalSeconds)).toEqual(
    [5, 2],
  );
  expect(audit.gets.filter((p) => p.endsWith('/system/disks'))).toHaveLength(2);
  expect(audit.sockets).toHaveLength(2);
});

for (const path of ['routes', 'firewall']) {
  test(
    path + ' keeps matching rows and filters stable when duplicate addresses reorder',
    async ({ page, baseURL }) => {
      await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
      const routes = path === 'routes';
      const endpoint = routes ? '/routing/routes' : '/network/connections';
      let reverse = false;
      await page.route(baseURL + '/api/v1' + endpoint, async (route) => {
        const response = await route.fetch({ maxRedirects: 0 });
        const body = await response.json();
        const key = routes ? 'routes' : 'connections';
        const original = body.data.data[key][0];
        const row = (n) =>
          routes
            ? { ...original, interface: 'eth' + n }
            : { ...original, localPort: 8100 + n, inode: String(n) };
        const rows = [row(1), row(2), row(1)];
        body.data.data[key] = reverse ? [rows[1], rows[0], rows[2]] : rows;
        if (reverse) body.data.sequence += 100;
        await route.fulfill({ response, json: body });
      });
      await page.goto('/' + path);
      await expect(page.getByText(/Demo data/)).toBeVisible();
      const rows = page.locator('tbody tr');
      await expect(rows).toHaveCount(3);
      const saved = await rows.nth(1).elementHandle();
      reverse = true;
      await page.getByRole('button', { name: 'Refresh now' }).click();
      await expect(rows.first()).toContainText(routes ? 'eth2' : '8102');
      expect(await rows.first().evaluate((node, previous) => node === previous, saved)).toBe(true);
      const filter = page.locator('.table-tools input');
      await filter.fill(routes ? 'eth1' : '8101');
      await expect(rows).toHaveCount(2);
      const cards = page.locator('.summary-strip button');
      await cards.nth(1).click();
      await expect(cards.nth(1)).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: 'Clear filters' }).click();
      await expect(cards.first()).toHaveAttribute('aria-pressed', 'true');
      await expect(filter).toHaveValue('');
      await expect(rows).toHaveCount(3);
    },
  );
}

test('Dashboard shares a single current snapshot and stream across widgets', async ({
  page,
  audit,
}) => {
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto('/dashboard');
  await expect(page.getByText('Live updates', { exact: true })).toBeVisible();
  const dashboard = page.locator('#dashboard');
  await expect(dashboard).not.toContainText('Preview');
  await expect(dashboard).toContainText('Demo data');
  await expect(dashboard.locator('app-metric-card')).toHaveCount(8);
  await expect(
    dashboard
      .locator('app-metric-card > .row:first-child')
      .filter({ hasText: /\d{2}:\d{2}:\d{2}/ }),
  ).toHaveCount(0);
  await expect(dashboard.locator(':scope > details')).toHaveCount(0);
  await expect(dashboard.locator('app-metric-card[label=RAM]')).toContainText('25%');
  await expect(dashboard.locator('app-processes-panel')).toContainText('RAM 25%');
  await expect(page.locator('header')).toContainText('HTTP ok');
  await expect(page.locator('header')).toContainText('Live');
  await page.screenshot({ path: 'tmp/f3-wide.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'tmp/f3-small.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect
    .poll(() => audit.frames.some((m) => m.type === 'update' && m.topic === 'metrics.current'), {
      timeout: 17000,
    })
    .toBe(true);
  expect(audit.frames.filter((m) => m.type === 'subscribed').map((m) => m.topic)).toEqual([
    'metrics.current',
  ]);
  expect(audit.sockets).toHaveLength(1);
  expect(audit.gets.slice().sort()).toEqual([
    '/api/v1/health',
    '/api/v1/local-demo/service',
    '/api/v1/metrics/current',
    '/api/v1/system/info',
  ]);
  await page.setViewportSize({ width: 1360, height: 900 });
  await dashboard.getByRole('button', { name: 'Pause', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText('Paused');
  await page.locator('nav a[href="/settings"]').click();
  await expect(page.locator('main')).toContainText('Demo data');
});
test('Dashboard handles late REST, section quality changes, loss and restart', async ({
  page,
  baseURL,
}) => {
  let resolve;
  const snapshot = new Promise((done) => (resolve = done));
  let release;
  const delayed = new Promise((done) => (release = done));
  await page.route(baseURL + '/api/v1/metrics/current', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    resolve(structuredClone(body.data));
    await delayed;
    await route.fulfill({ response, json: body });
  });
  let sendUpdate, disconnect;
  let connections = 0;
  let histories = 0;
  await page.route('**/metrics/history?*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    histories++;
    if (histories === 2) json.data.streamId = 'new-stream';
    await route.fulfill({ response, json });
  });
  await page.routeWebSocket('**/api/v1/ws', (ws) => {
    const restart = connections++ > 0;
    ws.onMessage(async (raw) => {
      const request = JSON.parse(raw);
      if (request.type !== 'subscribe') return;
      const data = structuredClone(await snapshot);
      if (restart) {
        data.streamId = 'new-stream';
        data.sequence = 1;
        for (const section of Object.values(data.sections)) {
          section.streamId = data.streamId;
          section.sequence = 1;
        }
      }
      const { memory, cpu, swap, temperature, sessions, network, processes, services } =
        data.sections;
      memory.data.usedPercent = restart ? 42 : 61;
      cpu.quality = 'warming_up';
      cpu.data.totalPercent = null;
      swap.data.enabled = false;
      swap.data.usedPercent = null;
      temperature.data.sensors[0].celsius = null;
      sessions.quality = 'partial';
      network.data.rxBytesPerSecond = 0;
      network.data.txBytesPerSecond = 1024;
      processes.data.processes = [
        {
          id: 'p1',
          pid: 42,
          uid: 1,
          username: null,
          name: 'worker',
          state: 'R',
          rssBytes: 1000,
          memoryPercent: 0,
          memoryReason: null,
          cpuPercent: 121,
          cpuReason: null,
        },
      ];
      services.data.units = [
        {
          name: 'example.service',
          scope: 'user',
          description: 'Example',
          activeState: 'active',
          loadState: 'loaded',
          subState: 'running',
          mainPid: 42,
        },
      ];
      services.data.runningCount = 1;
      const frame = {
        ...request,
        protocolVersion: 1,
        subscriptionId: 'a',
        streamId: data.streamId,
      };
      ws.send(JSON.stringify({ ...frame, type: 'subscribed' }));
      const push = (type) =>
        ws.send(
          JSON.stringify({
            ...frame,
            type,
            requestId: type === 'update' ? null : request.requestId,
            sequence: data.sequence,
            collectedAt: null,
            data,
          }),
        );
      sendUpdate = () => {
        memory.quality = 'stale';
        push('update');
      };
      disconnect = () => ws.close();
      push('snapshot');
    });
  });
  await page.goto('/dashboard');
  const ram = page.locator('app-metric-card[label=RAM]');
  await expect(ram).toContainText('61%');
  const response = page.waitForResponse('**/metrics/current');
  release();
  await response;
  await expect(page.locator('app-processes-panel')).toContainText('RAM 61%');
  for (const label of [
    'Warming up',
    'Disabled',
    'Sensor unavailable',
    'Partial data',
    '0 B/s',
    '1 KiB/s',
    'worker',
    'example.service',
  ])
    await expect(page.locator('#dashboard')).toContainText(label);
  await page.getByRole('button', { name: 'RAM history' }).click();
  sendUpdate();
  await expect(ram).toContainText('Last known values');
  await expect.poll(() => histories).toBe(1);
  disconnect();
  await expect(page.locator('header')).toContainText('Offline');
  await expect(ram).toContainText('61%');
  await expect(ram).toContainText('42%');
  await expect.poll(() => histories).toBe(2);
  await expect(page.locator('header')).toContainText('Live');
});

for (const interval of [2, 30]) {
  test(
    'Dashboard delivery at ' + interval + ' seconds stays on one connection',
    async ({ page, audit }) => {
      await page.addInitScript(
        (seconds) => localStorage.setItem('nodexora.refreshSeconds', String(seconds)),
        interval,
      );
      await page.goto('/dashboard');
      await expect(page.getByText('Live updates', { exact: true })).toBeVisible();
      const pause = page.getByRole('button', { name: 'Pause', exact: true });
      await pause.focus();
      await page.evaluate(() => document.fonts.ready);
      const card = page.locator('app-metric-card').first();
      await expect(card.locator('.value')).toBeVisible();
      const position = await card.boundingBox();
      await page.evaluate(() => {
        const host = document.querySelector('#dashboard');
        window.delivery = { longTasks: 0, patches: 0 };
        new PerformanceObserver(
          (entries) => (window.delivery.longTasks += entries.getEntries().length),
        ).observe({ type: 'longtask' });
        new MutationObserver(() => window.delivery.patches++).observe(host, {
          subtree: true,
          characterData: true,
        });
      });
      await expect
        .poll(() => audit.frames.some((m) => m.type === 'update'), { timeout: 40000 })
        .toBe(true);
      const frames = audit.frames.filter((m) => m.type === 'update' || m.type === 'snapshot');
      await expect(pause).toBeFocused();
      expect(await card.boundingBox()).toEqual(position);
      expect(audit.sockets).toHaveLength(1);
      expect(audit.gets.filter((p) => p.endsWith('/metrics/history'))).toHaveLength(0);
      expect(audit.gets.filter((p) => p === '/api/v1/local-demo/service')).toHaveLength(1);
      expect(audit.gets).toHaveLength(4);
      expect(
        audit.frames.filter((m) => m.type === 'subscribed').map((m) => m.intervalSeconds),
      ).toEqual([interval]);
      await expect(page.locator('header')).toContainText('Live');
      console.log(
        'Dashboard',
        interval,
        'seconds, payload bytes',
        frames.map((f) => Buffer.byteLength(JSON.stringify(f))),
        await page.evaluate(() => window.delivery),
      );
    },
  );
}

test('Dashboard history switches ranges and metrics independently of delivery', async ({
  page,
  audit,
}) => {
  await page.setViewportSize({ width: 1360, height: 900 });
  const queries = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.endsWith('/metrics/history')) queries.push(url.searchParams);
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'CPU history' }).click();
  const panel = page.locator('app-metric-history');
  await expect(panel.getByRole('slider')).toBeVisible();
  const chart = panel.getByRole('slider');
  await expect(panel).toContainText('Partial history');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await panel.getByRole('button', { name: '15 min', exact: true }).click();
  await expect.poll(() => queries.length).toBe(2);
  const query = queries[1];
  expect(Date.parse(query.get('to')) - Date.parse(query.get('from'))).toBe(900000);
  expect(query.get('series')).toBe('cpu');
  await expect(chart).toBeVisible();
  await chart.focus();
  await page.keyboard.press('Home');
  await expect(chart).toHaveAttribute('aria-valuenow', '1');
  await page.keyboard.press('End');
  await expect(chart).toHaveAttribute('aria-valuenow', await chart.getAttribute('aria-valuemax'));
  await panel.getByRole('combobox').selectOption('temperature:mock-sensor');
  await expect(panel).toContainText('30 °C');
  await expect.poll(() => queries.at(-1).get('series')).toBe('temperature:mock-sensor');
  await panel.getByRole('combobox').selectOption('rx');
  await expect(panel).toContainText('KiB/s');
  await expect(page.locator('app-metric-card[label=CPU]')).toContainText('25%');
  await expect(page.locator('header')).toContainText('Paused');
  expect(audit.gets.filter((p) => p.endsWith('/metrics/current'))).toHaveLength(1);
  expect(audit.sockets).toHaveLength(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole('combobox').selectOption('memory');
  await expect(panel).toContainText('25%');
  await panel.screenshot({ path: 'tmp/f3-history-small.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('Dashboard shows no readings when both current RX and its history are missing', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  await page.route('**/metrics/current', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.sections.network.data.rxBytesPerSecond = null;
    await route.fulfill({ response, json });
  });
  await page.route('**/metrics/history?*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    for (const series of json.data.series) if (series.name === 'rx') series.points = [];
    await route.fulfill({ response, json });
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'CPU history' }).click();
  const panel = page.locator('app-metric-history');
  await expect(panel.getByRole('slider')).toBeVisible();
  await panel.getByRole('combobox').selectOption('rx');
  await expect(panel.getByText('Loading history…')).toHaveCount(0);
  await expect(panel).toContainText('No readings');
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('History draws measured timestamps and leaves a break at missing values', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  await page.route('**/metrics/history?*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const params = new URL(route.request().url()).searchParams;
    const start = Date.parse(params.get('from'));
    const item = json.data.series[0];
    item.insufficientHistory = false;
    item.points = Array.from({ length: 150 }, (_, i) => {
      const windowStart = start + i * 2000;
      const value =
        i >= 58 && i <= 62
          ? null
          : Math.round(
              30 + 8 * Math.sin(i / 5) + 3 * Math.cos(i * 2) + 40 * Math.exp(-((i - 95) ** 2) / 35),
            );
      return {
        windowStart: new Date(windowStart).toISOString(),
        collectedAt: new Date(windowStart + 1000).toISOString(),
        sequence: i + 1,
        quality: value === null ? 'partial' : 'ok',
        mean: value,
        min: value,
        max: value,
      };
    });
    await route.fulfill({ response, json });
  });
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'CPU history' }).click();
  const panel = page.locator('app-metric-history');
  const chart = panel.getByRole('slider');
  await expect(chart).toHaveAttribute('aria-valuemax', '145');
  const d = await chart.locator('svg:not(.area) path').getAttribute('d');
  const area = await chart.locator('.area path').getAttribute('d');
  expect(area.match(/Z/g)).toHaveLength(2);
  expect(d.match(/M/g)).toHaveLength(2);
  await chart.focus();
  await page.keyboard.press('Home');
  await expect(panel).toContainText('33%');
  await page.keyboard.press('ArrowRight');
  await expect(chart).toHaveAttribute('aria-valuenow', '2');
  await chart.hover({ position: { x: 688, y: 50 } });
  await panel.screenshot({ path: 'tmp/f3-example.png' });
});

test('Services uses the live topic and process browsing reads the real empty API page', async ({
  page,
  audit,
}) => {
  await page.goto('/services');
  await expect(page.getByText('Live updates', { exact: true })).toBeVisible();
  await expect(page.getByText('No loaded services reported')).toBeVisible();
  expect(audit.frames.filter((m) => m.type === 'subscribed').map((m) => m.topic)).toEqual([
    'services',
  ]);
  expect(audit.gets.filter((p) => p.endsWith('/services'))).toHaveLength(1);
  await page.locator('nav a[href="/dashboard"]').click();
  const all = page.getByRole('button', { name: 'All processes' });
  await expect(all).toBeVisible();
  expect(audit.gets.filter((p) => p.endsWith('/processes'))).toHaveLength(0);
  await all.click();
  await expect(page.getByText('No matching processes')).toBeVisible();
  expect(audit.gets.filter((p) => p.endsWith('/processes'))).toHaveLength(1);
});

test('F14 confirms a single audited test restart in Services and restores its result on reload', async ({
  page,
}) => {
  const endpoint = '/api/v1/local-demo/service';
  const requests = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes(endpoint))
      requests.push(request.url());
  });
  await page.goto('/services');
  await expect(page.getByRole('region', { name: 'Test service' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Open test service controls' }).click();
  const panel = page.getByRole('region', { name: 'Test service' });
  const restart = panel.getByRole('button', { name: 'Restart', exact: true });
  const initial = await panel.getByText(/^Running · simulated-/).textContent();
  const attempt = Number(initial.split('simulated-')[1]) + 1;
  const dialog = page.getByRole('dialog', { name: 'Restart test service?' });

  await restart.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(dialog).toContainText('nodexora-f13-test.service');
  await expect(dialog).toContainText(initial);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(restart).toBeFocused();
  expect(requests.filter((url) => url.endsWith('/confirm'))).toHaveLength(0);

  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route('**/local-demo/service/*/confirm', async (route) => {
    await gate;
    await route.continue();
  });
  await restart.click();
  const confirm = dialog.getByRole('button', { name: 'Confirm restart' });
  try {
    await confirm.click();
    await expect(dialog.getByRole('status')).toContainText('Restart in progress');
    await expect(confirm).toBeDisabled();
    await confirm.dispatchEvent('click');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    expect(requests.filter((url) => url.endsWith('/confirm'))).toHaveLength(1);
  } finally {
    release();
  }
  await expect(dialog).toBeHidden();
  await expect(panel.getByRole('status')).toContainText('Restart verified · simulated-' + attempt);
  const id = await panel.locator('.audit-id').textContent();
  expect(requests.filter((url) => url.endsWith('/' + id + '/confirm'))).toHaveLength(1);
  await expect(restart).toBeFocused();
  await page.reload();
  await expect(panel.getByRole('status')).toContainText('Restart verified · simulated-' + attempt);
  await expect(panel.locator('.audit-id')).toHaveText(id);

  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: width <= 390 ? 'reduce' : 'no-preference' });
    await restart.click();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    expect((await dialog.boundingBox()).width).toBeLessThan(width);
    await page.screenshot({ path: 'tmp/design-system/services-test-restart-' + width + '.png' });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  expect(requests.filter((url) => url.endsWith('/confirm'))).toHaveLength(1);
});

test('F14 reads the audit after an unreadable restart response without executing again', async ({
  page,
}) => {
  let confirms = 0;
  await page.route('**/local-demo/service/*/confirm', async (route) => {
    confirms++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.fulfill({ json: { data: null } });
  });
  await page.goto('/services?demo=restart');
  const panel = page.getByRole('region', { name: 'Test service' });
  const restart = panel.getByRole('button', { name: 'Restart', exact: true });
  await restart.click();
  await page.getByRole('button', { name: 'Confirm restart' }).click();
  await expect(panel.getByRole('status')).toContainText('Restart outcome unknown');
  await expect(restart).toBeDisabled();
  await panel.getByRole('button', { name: 'Refresh status' }).click();
  await expect(panel.getByRole('status')).toContainText('Restart verified');
  expect(confirms).toBe(1);
});

test('F14 Quick Actions and Services share a confirmed restart while changing pages', async ({
  page,
}) => {
  const completed = Promise.withResolvers();
  const deliver = Promise.withResolvers();
  let confirms = 0;
  await page.route('**/local-demo/service/*/confirm', async (route) => {
    confirms++;
    const response = await route.fetch();
    const { data } = await response.json();
    completed.resolve(data.result);
    await deliver.promise;
    await route.fulfill({ response });
  });

  await page.goto('/services?demo=restart');
  await expect(
    page
      .getByRole('region', { name: 'Test service' })
      .getByRole('button', { name: 'Restart', exact: true }),
  ).toBeEnabled();
  await page.locator('nav a[href="/dashboard"]').click();
  const quick = page.locator('app-quick-actions').getByRole('region', { name: 'Test service' });
  const restart = quick.getByRole('button', { name: 'Restart test service' });
  await expect(restart).toBeEnabled();
  await restart.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Restart test service?' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Confirm restart' }).click();
  await expect(dialog.getByRole('status')).toContainText('Restart in progress');

  const services = page.getByRole('region', { name: 'Test service' });
  let result;
  try {
    result = await completed.promise;
    await page.goBack();
    await expect(page).toHaveURL(/\/services\?demo=restart$/);
    await expect(services.getByRole('status')).toContainText('Restart in progress');
    await expect(services.getByRole('button', { name: 'Restart', exact: true })).toBeDisabled();
  } finally {
    deliver.resolve();
  }
  await expect(services.getByRole('status')).toContainText(
    'Restart verified · ' + result.invocation,
  );
  await expect(services.locator('.audit-id')).toHaveText(result.id);

  await page.locator('nav a[href="/dashboard"]').click();
  const status = quick.getByRole('link', { name: 'Verified' });
  await expect(status).toHaveAttribute('title', 'Audit ID ' + result.id);
  await expect(status).toHaveAttribute('href', '/services?demo=restart');
  expect(confirms).toBe(1);

  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: width <= 390 ? 'reduce' : 'no-preference' });
    await quick.scrollIntoViewIfNeeded();
    await expect(restart).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await quick.screenshot({
      path: 'tmp/design-system/quick-actions-test-restart-' + width + '.png',
    });
  }
});

test('F14 stops and starts the test service from Quick Actions and Services with the same audit', async ({
  page,
}) => {
  const confirms = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().match(/\/local-demo\/service\/[^/]+\/confirm$/)
    ) {
      confirms.push(request.url());
    }
  });
  await page.goto('/dashboard');
  const quick = page.locator('app-quick-actions').getByRole('region', { name: 'Test service' });
  await quick.getByRole('button', { name: 'Stop test service' }).click();
  const stop = page.getByRole('dialog', { name: 'Stop test service?' });
  await expect(stop.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(stop).toContainText('Current state · Running');
  await stop.getByRole('button', { name: 'Confirm stop' }).click();
  await expect(stop).toBeHidden();
  const stopped = quick.getByRole('link', { name: 'Verified' });
  await expect(quick.getByRole('button', { name: 'Start test service' })).toBeEnabled();
  await expect(quick.getByRole('button', { name: 'Start test service' })).toBeFocused();
  const stopAudit = await stopped.getAttribute('title');
  await stopped.click();

  const services = page.getByRole('region', { name: 'Test service' });
  await expect(services.getByRole('status')).toContainText('Stop verified · Inactive');
  await expect(services.locator('.audit-id')).toHaveText(stopAudit.replace('Audit ID ', ''));
  await expect(services.getByRole('button', { name: 'Stop', exact: true })).toBeDisabled();
  await expect(services.getByRole('button', { name: 'Restart', exact: true })).toBeDisabled();
  await services.getByRole('button', { name: 'Start', exact: true }).click();
  const start = page.getByRole('dialog', { name: 'Start test service?' });
  await expect(start).toContainText('Current state · Inactive');
  await start.getByRole('button', { name: 'Confirm start' }).click();
  await expect(services.getByRole('status')).toContainText('Start verified · simulated-');
  const startAudit = await services.locator('.audit-id').textContent();
  await expect(services.getByRole('button', { name: 'Start', exact: true })).toBeDisabled();
  await expect(services.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled();

  await page.locator('nav a[href="/dashboard"]').click();
  await expect(quick.getByRole('link', { name: 'Verified' })).toHaveAttribute(
    'title',
    'Audit ID ' + startAudit,
  );
  await expect(quick.getByRole('button', { name: 'Restart test service' })).toBeEnabled();
  expect(confirms).toHaveLength(2);
  expect(confirms[0]).not.toBe(confirms[1]);
});

test('Services distinguishes unit scope, running and active and loads only expanded rows', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  const base = {
    name: 'worker@1.service',
    description: 'Background worker',
    loadState: 'loaded',
    scope: 'system',
    activeState: 'active',
    subState: 'running',
    mainPid: null,
  };
  const units = [
    base,
    { ...base, scope: 'user', subState: 'exited' },
    {
      ...base,
      name: 'backup.service',
      description: 'Backup scheduler',
      activeState: 'failed',
      subState: 'failed',
    },
    {
      ...base,
      name: 'bad/path.service',
      description: 'Unsupported unit name',
      activeState: 'inactive',
      subState: 'dead',
    },
  ];
  const details = [];
  await page.route('**/api/v1/services', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.data = { scope: 'mock', units, runningCount: 1 };
    await route.fulfill({ response, json });
  });
  await page.route('**/api/v1/services/*', async (route) => {
    const url = new URL(route.request().url());
    const scope = url.searchParams.get('scope');
    details.push([decodeURIComponent(url.pathname.split('/').at(-1)), scope]);
    await route.fulfill({
      json: {
        data: { ...units.find((u) => u.scope === scope), mainPid: scope === 'system' ? 111 : 222 },
      },
    });
  });
  await page.setViewportSize({ width: 1360, height: 850 });
  await page.goto('/services');
  const rows = page.locator('app-services article');
  await expect(rows).toHaveCount(4);
  expect(details).toEqual([]);
  await expect(page.getByText('Details unavailable')).toBeVisible();
  const group = page.getByRole('group', { name: 'Filter by service state' });
  await group.getByRole('button', { name: /^Active/ }).click();
  await expect(rows).toHaveCount(2);
  const stateField = page.getByRole('combobox', { name: 'Service state' });
  await stateField.selectOption('Running');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('system');
  await stateField.selectOption('Active, not running');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('user');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  const expand = page.getByRole('button', { name: 'Details for user worker@1.service' });
  await expand.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('app-unit-detail')).toContainText('222');
  await page.getByRole('searchbox').fill('worker');
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Services' }).locator('.chosen')).toContainText(
    'user',
  );
  await expect(page.getByRole('searchbox')).toHaveValue('worker');
  await page.getByRole('button', { name: 'Cards', exact: true }).click();
  await expect(page.locator('article.chosen')).toContainText('user');
  await page.getByRole('searchbox').clear();
  await page.locator('app-services').screenshot({ path: 'tmp/f4-services.png' });
  await page.getByRole('button', { name: 'Details for system worker@1.service' }).click();
  await expect(page.locator('app-unit-detail')).toContainText('111');
  expect(details).toEqual([
    ['worker@1.service', 'user'],
    ['worker@1.service', 'system'],
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'tmp/f4-services-mobile.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('combobox', { name: 'Scope' }).selectOption('user');
  await expect(page.locator('app-unit-detail')).toHaveCount(0);
  await page.getByRole('searchbox').fill('absent');
  await expect(page.getByText('No matching services')).toBeVisible();
});

test('Process browser preserves its page across live updates and resets filters independently', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '2'));
  const queries = [];
  await page.route('**/api/v1/processes?*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    const response = await route.fetch({
      url: new URL('/api/v1/processes', route.request().url()).href,
    });
    const body = await response.json();
    const second = params.has('cursor');
    const row = {
      pid: 32,
      id: 'boot:32:' + (second ? '200' : '100'),
      uid: 0,
      username: null,
      name: second ? 'worker-new' : 'worker',
      state: 'R',
      rssBytes: 65536,
      memoryPercent: 0,
      memoryReason: null,
      cpuPercent: second ? 102 : null,
      cpuReason: second ? null : 'BASELINE_UNAVAILABLE',
    };
    Object.assign(body.data.data, { processes: [row], nextCursor: second ? null : 'next' });
    await route.fulfill({ json: body });
  });
  await page.setViewportSize({ width: 1360, height: 850 });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'All processes' }).click();
  const panel = page.locator('app-processes-panel');
  const row = panel.locator('tbody tr');
  await expect(panel.getByRole('columnheader').nth(1)).toHaveText('UID');
  await expect(row.getByRole('cell').nth(1)).toHaveText('0');
  await expect(row).toContainText('Waiting');
  await panel.getByRole('searchbox').fill('worker');
  await panel.getByRole('textbox', { name: 'User ID' }).fill('0');
  await panel.getByRole('combobox').selectOption('pid');
  await expect(row).toContainText('worker');
  const old = await row.elementHandle();
  await panel.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(row).toContainText('worker-new');
  expect(await row.evaluate((node, last) => node === last, old)).toBe(false);
  expect(Object.fromEntries(queries.at(-1))).toMatchObject({
    uid: '0',
    search: 'worker',
    cursor: 'next',
    sort: 'pid',
    direction: 'asc',
    limit: '25',
  });
  const count = queries.length;
  const updates = () =>
    audit.frames.filter((m) => m.type === 'update' && m.topic === 'metrics.current').length;
  const start = updates();
  await expect.poll(updates, { timeout: 10000 }).toBeGreaterThan(start);
  await expect(panel).toContainText('Page 2');
  expect(queries).toHaveLength(count);
  await panel.screenshot({ path: 'tmp/f4-processes.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.screenshot({ path: 'tmp/f4-processes-mobile.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await panel.getByRole('button', { name: 'Previous' }).click();
  await expect(panel).toContainText('Page 1');
  await panel.getByRole('button', { name: 'Clear filters' }).click();
  await expect(panel.getByRole('searchbox')).toHaveValue('');
  await panel.getByRole('button', { name: 'Top 10 by CPU' }).click();
  await expect(panel.getByRole('searchbox')).toHaveCount(0);
});
test('Network shares traffic, follows interfaces and carries route and listener context', async ({
  page,
  audit,
}, testInfo) => {
  await page.goto('/network');
  const main = page.locator('main');
  await expect(main).toContainText('1 up / 2 total');
  await expect(main).toContainText('Listening');
  await expect(main.getByRole('columnheader', { name: 'Process', exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  await expect(main).not.toContainText('Shared by Dashboard');
  const bandwidth = page.locator('app-bandwidth');
  await expect(bandwidth).toContainText('Download (RX)');
  await expect(bandwidth).toContainText('Upload (TX)');
  await expect(bandwidth.locator('.plot svg')).toHaveCount(1);
  await expect(bandwidth.locator('.plot .trace')).toHaveCount(2);
  const inspection = bandwidth.getByRole('slider');
  await inspection.press('Home');
  await expect(inspection).toHaveAttribute('aria-valuenow', '1');
  await expect(inspection).toHaveAttribute('aria-valuetext', /RX .* TX /);
  await expect
    .poll(() => audit.frames.some((m) => m.topic === 'network.interfaces' && m.type === 'update'))
    .toBe(true);
  expect(audit.sockets).toHaveLength(1);
  expect(audit.gets.filter((p) => p.endsWith('/network/interfaces'))).toHaveLength(1);
  expect(audit.gets.filter((p) => p.endsWith('/metrics/history'))).toHaveLength(1);
  expect(audit.gets.some((p) => p.endsWith('/network/traffic'))).toBe(false);
  expect(audit.frames.some((m) => m.topic === 'network.traffic')).toBe(false);
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 941 });
    await page.screenshot({
      path: testInfo.outputPath('network-' + width + '.png'),
      fullPage: true,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  const picker = page.getByLabel('Interface', { exact: true });
  await picker.selectOption('bridge1');
  await expect(main).toContainText('No bandwidth history for this interface');
  await expect(page.locator('app-bandwidth')).toHaveCount(0);
  await expect(main).toContainText('Rate unavailable');
  await page.getByRole('button', { name: 'IPv6', exact: true }).click();
  await page.getByRole('link', { name: /View Routes/ }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: '2001:db8::/64' }).click();
  await page.getByRole('link', { name: /Open in Network/ }).click();
  await expect(page.locator('.chosen')).toContainText('2001:db8');
  await page.locator('main a[href="/firewall"]').click();
  await page.getByRole('link', { name: 'Open in Network' }).click();
  await expect(page.getByRole('button', { name: /Clear filter.*8080/ })).toBeVisible();
  expect(page.url()).not.toContain('8080');
  await page.getByRole('button', { name: 'UDP', exact: true }).click();
  await expect(main).toContainText('No matching sockets');
});
test('Network isolates missing addresses, truncated sockets and multipath during refresh', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  let refresh = false;
  await page.route(
    /\/api\/v1\/(network\/(interfaces|connections)|routing\/routes)$/,
    async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      const sample = json.data;
      const data = sample.data;
      if (refresh) sample.sequence += 100;
      if (data.interfaces) {
        data.currentAddress = null;
        data.addressReason = 'PREFERRED_ADDRESS_UNAVAILABLE';
        data.interfaces[0].addresses = [];
        if (refresh) data.interfaces.pop();
      }
      if (data.connections) data.truncated = true;
      if (data.routes)
        data.routes[0].multipath = ['demo0', 'bridge1'].map((name, index) => ({
          interface: name,
          gateway: '192.0.2.' + (index + 1),
          weight: 1,
        }));
      await route.fulfill({ response, json });
    },
  );
  await page.goto('/network');
  const main = page.locator('main');
  await expect(main).toContainText('PREFERRED_ADDRESS_UNAVAILABLE');
  await expect(main).toContainText('Truncated list');
  await expect(page.locator('.path')).toHaveCount(2);
  await expect(page.getByLabel('Bandwidth range')).toHaveValue('5');
  await page.getByLabel('Bandwidth range').selectOption('15');
  await expect.poll(() => audit.gets.filter((p) => p.endsWith('/metrics/history')).length).toBe(2);
  await page.getByLabel('Interface', { exact: true }).selectOption('bridge1');
  refresh = true;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(main).toContainText('Interface no longer listed');
  await expect(page.locator('app-bandwidth')).toHaveCount(0);
  await page.getByLabel('Interface', { exact: true }).selectOption('demo0');
  await expect(page.locator('app-bandwidth')).toBeVisible();
  expect(audit.sockets).toHaveLength(0);
});
test('Route inspector preserves multipath selection across Network and browser Back', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('nodexora.refreshSeconds', '0');
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
  });
  let removed = false;
  await page.route('**/routing/routes', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const data = json.data.data;
    if (removed) json.data.sequence += 100;
    else
      data.routes.push({
        ...data.routes[0],
        table: '100',
        destination: '10.0.0.0/8',
        multipath: [
          { interface: 'demo0', gateway: '192.0.2.1', weight: 2 },
          { interface: 'bridge1', gateway: '192.0.2.2', weight: 3 },
        ],
      });
    await route.fulfill({ response, json });
  });
  await page.goto('/routes');
  await page.getByRole('button', { name: /IPv4 routes/ }).click();
  await page.getByLabel('Routing table', { exact: true }).selectOption('100');
  const destination = page.getByRole('button', { name: '10.0.0.0/8' });
  await destination.press('Enter');
  await expect(page.locator('.hops')).toContainText('Weight 3');
  await page.getByRole('button', { name: 'Copy destination' }).click();
  await expect(page.getByText(/Copy unavailable/)).toBeVisible();
  await page.getByRole('link', { name: /Open in Network/ }).click();
  await expect(page.locator('.chosen')).toContainText('10.0.0.0/8');
  await expect(page.locator('app-route-path .path')).toHaveCount(2);
  await expect(page.locator('app-bandwidth h3 small')).toHaveCount(2);
  expect(page.url()).not.toContain('10.0.0.0');
  await page.getByRole('link', { name: /View Routes/ }).click();
  await expect(page.getByLabel('Routing table', { exact: true })).toHaveValue('100');
  await expect(page.getByRole('button', { name: /IPv4 routes/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(destination).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(page.locator('.chosen')).toContainText('10.0.0.0/8');
  await page.goBack();
  await expect(destination).toBeFocused();
  removed = true;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText(/Route no longer listed/)).toBeVisible();
  await expect(page.locator('app-route-path')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Open in Network/ })).toHaveCount(0);
  expect(audit.sockets).toHaveLength(0);
});

test('Services limits journal access to the matching user unit', async ({ page, audit }) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  const units = [
    'nginx',
    'ssh',
    'docker',
    'postgresql',
    'nodexora-api',
    'nodexora-api',
    'backup',
  ].map((name, i) => ({
    scope: i === 5 ? 'user' : 'system',
    name: name + '.service',
    description: [
      'Web server',
      'Secure shell',
      'Container runtime',
      'Database server',
      'System instance',
      'NodeXora API',
      'Scheduled backup',
    ][i],
    loadState: 'loaded',
    activeState: i === 6 ? 'failed' : 'active',
    subState: i === 6 ? 'failed' : 'running',
    mainPid: null,
  }));
  await page.route('**/api/v1/services', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.data = { scope: 'mock', units, runningCount: 6 };
    await route.fulfill({ response, json });
  });
  await page.route('**/api/v1/services/*', async (route) => {
    const url = new URL(route.request().url());
    const data = units.find(
      (unit) =>
        unit.name === url.pathname.split('/').at(-1) &&
        unit.scope === url.searchParams.get('scope'),
    );
    await route.fulfill({ json: { data: { ...data, mainPid: 321 } } });
  });
  await page.goto('/services');
  await page.getByRole('button', { name: 'Cards', exact: true }).click();
  await expect(page.locator('article')).toHaveCount(6);
  const journalRequests = [];
  await page.route('**/api/v1/logs?*', (route) => {
    journalRequests.push(new URL(route.request().url()).searchParams.get('limit'));
    return route.fulfill({
      json: {
        data: {
          scope: 'mock NodeXora journal',
          direction: 'forward',
          hasMore: false,
          gaps: null,
          nextCursor: null,
          entries: ['Configuration loaded', 'Listening on local socket', 'Health check passed'].map(
            (message, i) => ({
              cursor: 's=' + i,
              unit: 'nodexora-api.service',
              timestamp: new Date(Date.UTC(2026, 1, 1, 10, 0, i)).toISOString(),
              priority: 6,
              pid: 321,
              identifier: 'NodeXora',
              bootId: null,
              message,
            }),
          ),
        },
      },
    });
  });
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.locator('article')).toHaveCount(7);
  await page.getByRole('button', { name: /Inspect failed/ }).click();
  await expect(page.locator('#unit-details')).toContainText('backup.service');
  await page.getByRole('button', { name: 'Details for system nodexora-api.service' }).click();
  await expect(page.locator('app-unit-detail')).toContainText('System instance');
  expect(audit.gets.filter((p) => p.endsWith('/logs'))).toHaveLength(0);
  expect(journalRequests).toEqual([]);
  await page.getByRole('button', { name: 'Details for user nodexora-api.service' }).click();
  await expect(page.locator('app-unit-detail')).toContainText('321');
  expect(journalRequests).toEqual([]);
  await page.getByRole('button', { name: 'Logs', exact: true }).click();
  await expect(page.locator('app-service-journal')).toContainText('mock NodeXora journal');
  await expect(page.locator('app-service-journal .list-item')).toHaveCount(3);
  await expect(page.locator('app-service-journal')).toContainText('Health check passed');
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await page.getByRole('button', { name: 'Cards', exact: true }).click();
  expect(journalRequests).toEqual(['3']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 941 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    if (width > 720) {
      const rail = await page.locator('app-sidebar aside').boundingBox();
      expect((await page.locator('h1').boundingBox()).x).toBeGreaterThanOrEqual(
        rail.x + rail.width,
      );
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({
      path: 'tmp/design-system/services-populated-' + width + '.png',
      fullPage: true,
    });
  }
  await page.getByRole('link', { name: /View Logs/ }).click();
  await expect(page.locator('app-logs')).toContainText(
    'Current user journal · nodexora-api.service',
  );
});

test('Firewall follows an IPv6 listener and clears details when it disappears', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  let removed = false;
  await page.route('**/network/connections', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const data = json.data.data;
    data.truncated = true;
    if (removed) json.data.sequence += 100;
    else
      data.connections.push({
        ...data.connections[0],
        localAddress: '::',
        protocol: 'tcp6',
        inode: '12345',
      });
    await route.fulfill({ response, json });
  });
  await page.goto('/firewall');
  const port = page.getByRole('button', { name: /Inspect tcp6/ });
  await port.press('Enter');
  await expect(page.locator('dd')).toContainText(['IPv6', '::', 'Wildcard']);
  await expect(page.getByText(/Partial socket list/)).toBeVisible();
  await page.getByRole('link', { name: 'Open in Network' }).click();
  await expect(page.getByRole('button', { name: /Clear filter/ })).toContainText('[::]:8080');
  await expect(page.locator('tbody').last().locator('tr')).toHaveCount(1);
  await page.locator('nav a[href="/firewall"]').click();
  await port.click();
  removed = true;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText(/Socket no longer listed/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open in Network' })).toHaveCount(0);
  expect(audit.sockets).toHaveLength(0);
});

test('Network releases all live resources between visits', async ({ page, audit, request }) => {
  const [interfaces, traffic] = await Promise.all(
    ['interfaces', 'traffic'].map(
      async (name) => (await (await request.get('/api/v1/network/' + name)).json()).data,
    ),
  );
  expect(interfaces.streamId).toBe(traffic.streamId);
  expect(interfaces.data.interfaces.map((i) => i.id)).toEqual(
    traffic.data.interfaces.map((i) => i.id),
  );
  if (interfaces.sequence === traffic.sequence) expect(interfaces).toEqual(traffic);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/settings');
  const session = await page.context().newCDPSession(page);
  const snapshots = [];
  for (let visit = 1; visit <= 5; visit++) {
    await page.locator('nav a[href="/network"]').click();
    await expect
      .poll(() => audit.frames.filter((m) => m.type === 'subscribed').length)
      .toBe(3 * visit);
    await expect(page.locator('app-bandwidth')).toBeVisible();
    const button = page.getByRole('button', { name: 'IPv6', exact: true });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    const closed = audit.sockets.at(-1).waitForEvent('close');
    await page.locator('nav a[href="/settings"]').click();
    await closed;
    await expect(page.locator('app-network')).toHaveCount(0);
    expect(audit.sockets).toHaveLength(visit);
    if (visit === 3 || visit === 5) {
      await session.send('HeapProfiler.collectGarbage');
      const { usedSize } = await session.send('Runtime.getHeapUsage');
      snapshots.push({ visit, usedSize, ...(await session.send('Memory.getDOMCounters')) });
    }
  }
  console.log('Network after GC', snapshots);
  await session.detach();
});

test('Logs uses the local journal and releases it on pause, explorer and exit', async ({
  page,
  audit,
}) => {
  await page.goto('/logs');
  await expect(page.getByText('No journal entries in this window.')).toBeVisible();
  expect(audit.frames.filter((m) => m.topic === 'logs' && m.type === 'subscribed')).toHaveLength(1);
  expect(audit.gets.filter((p) => p.endsWith('/logs'))).toHaveLength(1);
  await expect(page.locator('main')).not.toContainText('Terminal');
  await page.getByLabel('Auto-scroll').uncheck();
  await page.getByRole('button', { name: /Jump to latest/ }).click();
  await expect(page.getByLabel('Auto-scroll')).toBeChecked();
  const closed = audit.sockets[0].waitForEvent('close');
  await page.getByRole('button', { name: 'Pause stream' }).click();
  await closed;
  await expect(page.getByLabel('Auto-scroll')).toBeChecked();
  await page.getByLabel('Auto-scroll').uncheck();
  await page.getByRole('button', { name: 'Resume stream' }).click();
  await expect(page.getByLabel('Auto-scroll')).not.toBeChecked();
  await expect.poll(() => audit.gets.filter((p) => p.endsWith('/logs')).length).toBe(2);
  const second = audit.sockets[1].waitForEvent('close');
  await page.getByRole('button', { name: 'Log Explorer' }).click();
  await second;
  await page.getByLabel('Since (local)').fill('2026-04-14T12:00');
  await page.getByLabel('Until (local)').fill('2026-04-14T10:00');
  await page.getByRole('button', { name: 'Apply dates' }).click();
  await expect(page.getByRole('alert')).toContainText('Start time');
  await page.getByRole('button', { name: 'Live Logs' }).click();
  await expect(page.getByText('No journal entries in this window.')).toBeVisible();
  const final = audit.sockets.at(-1).waitForEvent('close');
  await page.locator('nav a[href="/settings"]').click();
  await final;
});

test('Logs handles overlapping reads, safe text, selection, gaps and reconnect', async ({
  page,
  audit,
}, testInfo) => {
  const entry = (id) => ({
    cursor: 's=' + id,
    unit: 'nodexora-api.service',
    timestamp: new Date(Date.UTC(2026, 1, 1, 10, 0, id)).toISOString(),
    priority: id === 24 ? null : id % 5 === 0 ? 3 : id % 4 === 0 ? 4 : 6,
    pid: 300,
    identifier: 'NodeXora',
    bootId: null,
    message:
      id === 24 ? '<img src=x onerror=alert(1)>' : 'Request ' + id + ' · GET /api/v1/system/info',
  });
  const data = (entries) => ({
    scope: 'Isolated test journal',
    entries,
    nextCursor: entries.at(-1)?.cursor ?? null,
    hasMore: false,
    direction: 'forward',
    gaps: null,
  });
  let release;
  const delayed = new Promise((resolve) => (release = resolve));
  let send,
    disconnect,
    reads = 0,
    connections = 0;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let checks = 0;
  await page.route('**/services/nodexora-api.service?scope=user', (route) => {
    checks++;
    return route.fulfill({
      json: {
        data: {
          name: 'nodexora-api.service',
          scope: 'user',
          description: 'API',
          loadState: 'loaded',
          activeState: 'active',
          subState: 'running',
          mainPid: 300,
        },
      },
    });
  });
  await page.route('**/logs?*', async (route) => {
    if (++reads === 1) await delayed;
    await route.fulfill({
      json: { data: data(Array.from({ length: 24 }, (_, i) => entry(i + 1))) },
    });
  });
  await page.routeWebSocket('**/api/v1/ws', (ws) => {
    const streamId = 'stream' + ++connections;
    disconnect = () => ws.close();
    ws.onMessage((raw) => {
      const msg = JSON.parse(raw);
      if (msg.type !== 'subscribe') return;
      send = (frame) =>
        ws.send(
          JSON.stringify({
            protocolVersion: 1,
            streamId,
            topic: 'logs',
            subscriptionId: 'active',
            ...frame,
          }),
        );
      send({ type: 'subscribed', requestId: msg.requestId });
      send({ type: 'resync_required', reason: 'LOAD_RECENT_LOGS_VIA_REST' });
      send({
        type: 'update',
        sequence: 1,
        collectedAt: null,
        requestId: null,
        data: data([entry(24), entry(25)]),
      });
    });
  });
  await page.goto('/logs');
  await expect.poll(() => reads).toBe(1);
  release();
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(25);
  await expect(page.locator('tbody img')).toHaveCount(0);
  await page.getByLabel('Severity or higher').selectOption('unknown');
  await expect(rows).toHaveCount(1);
  await rows.getByRole('button').press('Enter');
  await expect(page.locator('pre')).toContainText('<img');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Search loaded entries').fill('Request 12');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('.activity')).toContainText('1 visible');
  await expect(page.locator('app-log-summary .level b')).toHaveText('1');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Auto-scroll').uncheck();
  send({
    type: 'update',
    sequence: 2,
    collectedAt: null,
    requestId: null,
    data: data([entry(26)]),
  });
  await expect(rows).toHaveCount(26);
  await expect(page.locator('.foot')).toContainText('1 new matching');
  await expect(page.locator('pre')).toContainText('<img');
  expect(checks).toBe(0);
  const summary = page.locator('app-log-summary');
  await summary.getByRole('button', { name: 'Check status' }).click();
  await expect(summary).toContainText('Running');
  expect(checks).toBe(1);
  await summary.locator('.incident').first().press('Enter');
  await expect(page.locator('pre')).toContainText('Request 25');
  await page.getByRole('button', { name: 'Expand', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Expand', exact: true })).toBeVisible();
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 941 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({
      path: 'tmp/design-system/logs-populated-' + width + '.png',
      fullPage: true,
    });
    await page.screenshot({ path: testInfo.outputPath('logs-' + width + '.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  send({
    type: 'update',
    sequence: 3,
    collectedAt: null,
    requestId: null,
    data: data(Array.from({ length: 200 }, (_, i) => entry(27 + i))),
  });
  await expect(rows).toHaveCount(200);
  await expect(page.locator('pre')).toContainText('Request 25');
  await expect(page.getByText(/Outside the current results/)).toBeVisible();
  send({ type: 'resync_required', reason: 'JOURNAL_GAP' });
  await expect(page.getByText(/Journal gap/)).toBeVisible();
  await expect.poll(() => reads).toBe(2);
  expect(connections).toBe(1);
  disconnect();
  await expect.poll(() => reads).toBe(3);
  await expect(rows).toHaveCount(25);
  await expect(page.locator('pre')).toContainText('Request 25');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('pre')).toHaveCount(0);
  expect(connections).toBe(2);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Request 12');
});

test('Logs Explorer keeps dates and priority across pages and isolates unavailable actions', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('nodexora.refreshSeconds', '0');
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
  });
  const queries = [];
  await page.route('**/api/v1/logs?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    const next = params.has('cursor');
    const entry = {
      unit: 'nodexora-api.service',
      timestamp: '2026-04-14T10:00:00.123Z',
      pid: null,
      bootId: null,
      priority: 3,
      identifier: 'NodeXora',
      cursor: next ? 'two' : 'one',
      message: next ? 'Second entry' : 'First entry',
    };
    return route.fulfill({
      json: {
        data: {
          entries: [entry],
          scope: 'Test journal',
          direction: 'forward',
          hasMore: !next,
          nextCursor: entry.cursor,
          gaps: null,
        },
      },
    });
  });
  await page.route('**/services/nodexora-api.service?scope=user', (route) =>
    // A system unit with the same name must never supply the user journal's status.
    route.fulfill({
      json: {
        data: {
          name: 'nodexora-api.service',
          scope: 'system',
          description: 'System instance',
          loadState: 'loaded',
          activeState: 'active',
          subState: 'running',
          mainPid: 300,
        },
      },
    }),
  );
  await page.goto('/logs');
  await page.getByRole('button', { name: 'Log Explorer' }).click();
  await page.getByLabel('Since (local)').fill('2026-04-14T00:00');
  await page.getByLabel('Until (local)').fill('2026-04-14T23:59');
  await page.getByLabel('Severity or higher').selectOption('3');
  await expect.poll(() => queries.at(-1)?.get('priority')).toBe('3');
  await page.locator('tbody button').press('Enter');
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByText('Select the text to copy it manually.')).toBeVisible();
  await page.getByRole('button', { name: 'Check status' }).click();
  await expect(page.locator('app-log-summary')).toContainText('Status unavailable');
  await expect(page.locator('pre')).toHaveText('First entry');
  await page.getByRole('button', { name: /Next →/ }).click();
  await expect(page.locator('tbody')).toContainText('Second entry');
  await expect(page.locator('pre')).toHaveCount(0);
  const last = queries.at(-1);
  expect(last.get('cursor')).toBe('one');
  expect(last.get('priority')).toBe('3');
  for (const field of ['since', 'until']) {
    expect(last.get(field)).toBeTruthy();
    expect(last.get(field)).toBe(queries.at(-2).get(field));
  }
  expect(audit.sockets).toHaveLength(0);
  const previous = page.getByRole('button', { name: /Previous/ });
  await previous.click();
  await expect(page.locator('tbody')).toContainText('First entry');
  await expect(previous).toHaveCount(0);
  expect(queries.at(-1)).toBe(last);
  await page.setViewportSize({ width: 320, height: 941 });
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.screenshot({ path: 'tmp/design-system/logs-explorer-320.png', fullPage: true });
});

test('Logs distinguishes access denied from an empty journal and retries', async ({
  page,
  audit,
}) => {
  let denied = true;
  await page.route('**/logs?*', async (route) => {
    if (denied) await route.fulfill({ status: 403, json: {} });
    else await route.continue();
  });
  await page.goto('/logs');
  await expect(page.getByRole('alert')).toContainText('Access denied');
  // Edge reports the intentionally rejected request to the console.
  expect(audit.errors.shift()).toMatch(/^Failed to load resource: .*403 \(Forbidden\)$/);
  await expect(page.locator('main')).not.toContainText('No journal entries');
  denied = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('No journal entries in this window.')).toBeVisible();
});
test('Logs respects a paused start and releases subscriptions on repeated navigation', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/logs');
  await expect(page.getByText('No journal entries in this window.')).toBeVisible();
  expect(audit.sockets).toHaveLength(0);

  const session = await page.context().newCDPSession(page);
  for (let visit = 1; visit <= 5; visit++) {
    if (visit > 1) await page.locator('nav a[href="/logs"]').click();
    await expect(page.getByText('No journal entries in this window.')).toBeVisible();
    await page.getByRole('button', { name: 'Resume stream' }).click();
    expect(await page.evaluate(() => localStorage.getItem('nodexora.refreshSeconds'))).toBe('0');
    await expect
      .poll(() => audit.frames.filter((m) => m.topic === 'logs' && m.type === 'subscribed').length)
      .toBe(visit);
    await expect(page.getByText('No journal entries in this window.')).toBeVisible();
    expect(audit.sockets).toHaveLength(visit);
    const close = audit.sockets.at(-1).waitForEvent('close');
    await page.locator('nav a[href="/settings"]').click();
    await close;
    if (visit === 3 || visit === 5) {
      await session.send('HeapProfiler.collectGarbage');
      const { usedSize } = await session.send('Runtime.getHeapUsage');
      console.log('Logs after GC', visit, usedSize, await session.send('Memory.getDOMCounters'));
    }
  }
  expect(audit.gets.filter((p) => p.endsWith('/logs'))).toHaveLength(10);
  await session.detach();
});

test('F11 metric notifications share the live stream, confirm usage and recover', async ({
  page,
  audit,
}) => {
  const response = await page.request.get('/api/v1/metrics/current');
  const { data } = await response.json();
  const start = Date.now();
  let send;
  let connected = 0;
  let subscriptions = 0;
  await page.routeWebSocket('**/api/v1/ws', (socket) => {
    connected++;
    socket.onMessage((raw) => {
      const request = JSON.parse(raw);
      if (request.type === 'unsubscribe') return;
      expect(request.topic).toBe('metrics.current');
      subscriptions++;
      const envelope = {
        protocolVersion: 1,
        topic: request.topic,
        streamId: data.streamId,
        subscriptionId: 'alerts',
      };
      socket.send(
        JSON.stringify({ ...envelope, type: 'subscribed', requestId: request.requestId }),
      );
      send = (type) => {
        data.sequence++;
        socket.send(
          JSON.stringify({
            ...envelope,
            type,
            requestId: null,
            collectedAt: null,
            sequence: data.sequence,
            data,
          }),
        );
      };
    });
  });

  function readings(value, ms) {
    const at = new Date(start + ms).toISOString();
    for (const [metric, field] of [
      ['cpu', 'totalPercent'],
      ['memory', 'usedPercent'],
      ['disks', 'usedPercent'],
    ]) {
      const section = data.sections[metric];
      Object.assign(section, {
        sequence: section.sequence + 1,
        quality: 'ok',
        reason: null,
        collectedAt: at,
        lastSuccessAt: at,
      });
      section.data[field] = value;
    }
    send('update');
  }

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Notifications', exact: true }).press('Enter');
  const cpu = page.getByRole('group', { name: 'CPU', exact: true });
  await cpu.getByRole('button', { name: 'Enable rule' }).click();
  await expect(cpu.getByRole('alert')).toContainText('threshold above 0');
  await expect(cpu.getByLabel('Alert at (%)')).toBeFocused();
  expect(connected).toBe(0);

  for (const label of ['CPU', 'RAM', 'Root filesystem (/)']) {
    const rule = page.getByRole('group', { name: label, exact: true });
    await rule.getByLabel('Alert at (%)').fill('80');
    await rule.getByLabel('Recover at (%)').fill('70');
    await rule.getByLabel('Hold for (seconds)').fill('5');
    await rule.getByLabel('Hold for (seconds)').press('Enter');
    await expect(rule).toContainText('At or above 80% for 5 s');
  }
  await expect.poll(() => subscriptions).toBe(1);
  expect(audit.gets.filter((path) => path === '/api/v1/metrics/current')).toHaveLength(0);

  await cpu.getByLabel('Recover at (%)').fill('80');
  await cpu.getByRole('button', { name: 'Save rule' }).click();
  await expect(cpu.getByLabel('Recover at (%)')).toBeFocused();
  await expect(cpu.getByRole('alert')).toContainText('below the alert threshold');
  await expect(cpu).toContainText('Recovery at or below 70%');
  await cpu.getByLabel('Recover at (%)').fill('70');
  await cpu.getByRole('button', { name: 'Save rule' }).click();

  const notices = page.locator('.notices .notice');
  readings(90, 0);
  await expect(cpu).toContainText('Confirming high usage');
  readings(75, 2000);
  await expect(cpu).toContainText('Normal');
  await expect(notices).toHaveCount(0);

  readings(90, 3000);
  await expect(cpu).toContainText('Confirming high usage');
  send('error');
  await expect(cpu).toContainText('Unavailable');
  readings(90, 8000);
  await expect(cpu).toContainText('Confirming high usage');
  send('update');
  await expect(notices).toHaveCount(0);

  readings(91, 13000);
  await expect(notices).toHaveCount(3);
  const delivery = page.getByRole('checkbox', { name: 'Show in panel' });
  await delivery.uncheck();
  await expect(notices).toHaveCount(0);
  await expect(cpu).toContainText('High usage');
  await delivery.check();
  await expect(notices).toHaveCount(3);
  await expect(notices.filter({ hasText: 'Root filesystem (/) high usage' })).toContainText(
    'Demo data',
  );
  await expect(notices.getByRole('link', { name: 'Review storage' })).toHaveAttribute(
    'href',
    '/storage',
  );
  await page.getByRole('button', { name: 'Dismiss CPU notification' }).press('Enter');
  readings(89, 14000);
  await expect(notices).toHaveCount(2);
  await expect(notices.filter({ hasText: 'CPU high usage' })).toHaveCount(0);

  await page.locator('nav a[href="/dashboard"]').click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  readings(70, 15000);
  await expect(notices.filter({ hasText: 'recovered' })).toHaveCount(3);
  expect(connected).toBe(1);
  expect(subscriptions).toBe(1);
  expect(audit.gets.filter((path) => path === '/api/v1/metrics/current')).toHaveLength(1);

  await page.reload();
  await page.locator('nav a[href="/settings"]').click();
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 941 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(cpu.getByLabel('Alert at (%)')).toHaveValue('80');
    await expect(cpu.getByLabel('Alert at (%)')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({
      path: 'tmp/design-system/settings-notifications-' + width + '.png',
      fullPage: true,
    });
  }
  for (const label of ['CPU', 'RAM', 'Root filesystem (/)']) {
    const rule = page.getByRole('group', { name: label, exact: true });
    await rule.getByRole('button', { name: 'Disable rule' }).click();
    await expect(rule.getByRole('button', { name: 'Enable rule' })).toBeVisible();
  }
});

test('Settings previews changes without subscriptions, persists interval and resets local options', async ({
  page,
  audit,
}) => {
  await page.goto('/settings');
  const preview = page.locator('.preview');
  await expect(preview).toContainText('mock-host');
  const initial = [...audit.gets];
  await page.getByRole('button', { name: 'Ocean' }).press('Enter');
  await page.getByRole('checkbox', { name: /Compact layout/ }).check();
  await expect(page.locator('app-root')).toHaveAttribute('data-accent', 'Ocean');
  await expect(page.locator('app-root')).toHaveClass(/compact/);
  await page.getByRole('button', { name: 'Monitoring', exact: true }).press('Enter');
  const automatic = page.getByRole('checkbox', { name: /Automatic updates/ });
  await automatic.uncheck();
  await expect(preview).toContainText('Paused');
  await automatic.check();
  await page.getByRole('button', { name: '10 s', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 941 });
  await expect(preview).toContainText('Every 10 s');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.screenshot({ path: 'tmp/design-system/settings-monitoring-320.png', fullPage: true });
  await page.getByRole('button', { name: 'Connection', exact: true }).click();
  await page.getByRole('checkbox', { name: /Connection lost/ }).uncheck();
  await expect(preview).toContainText(/Connection lost\s*Off/);
  await expect(preview).toContainText('Compact');
  await expect(preview).toContainText('Ocean');
  await expect(preview).toContainText('Every 10 s');
  expect(audit.gets).toEqual(initial);
  expect(audit.sockets).toHaveLength(0);
  await page.reload();
  await expect(preview).toContainText('Every 10 s');
  await page.getByRole('button', { name: 'Connection', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: /Connection lost/ })).not.toBeChecked();
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 941 });
    await page.screenshot({
      path: 'tmp/design-system/settings-connection-' + width + '.png',
      fullPage: true,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  const reset = page.getByRole('button', { name: 'Restore defaults…', exact: true });
  await reset.click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(reset).toBeFocused();
  await reset.click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(reset).toBeFocused();
  await expect(preview).toContainText('Ocean');
  await reset.click();
  await page.getByRole('button', { name: 'Restore defaults', exact: true }).click();
  await expect(preview).toContainText('Every 5 s');
  await expect(preview).toContainText('Comfortable');
  await expect(preview).toContainText('Violet');
  await expect(page.getByRole('checkbox', { name: /Connection lost/ })).toBeChecked();
  expect(audit.sockets).toHaveLength(0);
});

test('Settings restores valid fields, applies display formats and clears saved rules on reset', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('nx11-seeded')) return;
    sessionStorage.setItem('nx11-seeded', 'true');
    localStorage.setItem('nodexora.display', JSON.stringify({ accent: 'Mint', scale: 999 }));
    localStorage.setItem('nodexora.refreshSeconds', '0');
    localStorage.setItem(
      'nodexora.notificationRules',
      JSON.stringify({ cpu: { threshold: 80, recovery: 70, seconds: 5 } }),
    );
  });
  await page.goto('/settings');
  await expect(page.getByText('Some saved settings were invalid.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mint', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('button', { name: '100%', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: '110%', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Reduce motion' }).check();
  await page.getByLabel('Start page').selectOption({ label: 'Storage' });
  await expect(page.locator('app-root')).toHaveCSS('zoom', '1.1');
  await expect(page.locator('app-root')).toHaveClass(/reduce-motion/);
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await page.getByRole('button', { name: 'Monitoring', exact: true }).click();
  await page.getByRole('button', { name: '1 min', exact: true }).click();
  await page.getByRole('button', { name: '12 h', exact: true }).click();
  await page.getByLabel('Time zone').selectOption('utc');
  await page.getByRole('button', { name: 'KB / MB', exact: true }).click();
  await expect(page.locator('.preview')).toContainText(/(?:AM|PM) · UTC/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/storage$/);
  await expect(page.locator('app-storage')).toContainText('1 KB');
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Restore defaults…', exact: true }).click();
  await expect(
    page.getByText('This clears your metric notification rules.', { exact: false }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Restore defaults', exact: true }).click();
  await expect(page.getByText('Browser defaults restored.', { exact: true })).toBeVisible();
  await expect(page.locator('app-root')).toHaveCSS('zoom', '1');
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(
    page.getByRole('group', { name: 'CPU', exact: true }).getByLabel('Alert at (%)'),
  ).toBeEmpty();
  await page.goto('/');
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('Settings Access reports the local demo scope without offering sign-in', async ({
  page,
  audit,
}) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Access', exact: true }).press('Enter');
  const access = page.locator('#settings-panel');
  await expect(access.getByRole('heading', { name: 'Current access' })).toBeVisible();
  await expect(access).toContainText('Local demo');
  await expect(access).toContainText('mock-host');
  await expect(access).toContainText('Not configured');
  await expect(access).toContainText('Test service only');
  await expect(access.getByRole('textbox')).toHaveCount(0);
  expect(audit.sockets).toHaveLength(0);
});

test('Settings survives disabled storage and preserves session changes across routes', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('disabled', 'SecurityError');
      },
    });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/settings');
  await expect(page.getByRole('alert')).toContainText('Session only');
  await page.getByRole('button', { name: 'Mint' }).click();
  await page.getByRole('button', { name: 'Monitoring', exact: true }).click();
  await page.getByRole('button', { name: '30 s', exact: true }).click();
  await page.locator('nav a[href="/network"]').click();
  await expect
    .poll(() => audit.frames.filter((m) => m.type === 'subscribed').map((m) => m.intervalSeconds))
    .toEqual([30, 30, 30]);
  await page.locator('nav a[href="/settings"]').click();
  await expect(page.locator('.preview')).toContainText('Mint');
  await expect(page.locator('.preview')).toContainText('Every 30 s');
  await page.reload();
  await expect(page.locator('.preview')).toContainText('Every 5 s');
});

test('Settings and all live routes discard reconnects after navigation during 1013', async ({
  page,
}) => {
  const visits = [];
  await page.routeWebSocket('**/api/v1/ws', (ws) => {
    const topics = [];
    visits.push(topics);
    ws.onMessage((raw) => {
      const msg = JSON.parse(raw);
      if (msg.type !== 'subscribe') return;
      topics.push(msg.topic);
      if (topics[0] !== 'network.interfaces' || topics.length === 3)
        ws.close({ code: 1013, reason: 'slow client' });
    });
  });
  await page.goto('/settings');
  for (const route of [
    'dashboard',
    'network',
    'routes',
    'services',
    'firewall',
    'logs',
    'storage',
  ]) {
    // The previous page can still show Offline while the next lazy route loads.
    const visit = visits.length;
    await page.locator('nav a[href="/' + route + '"]').click();
    await expect.poll(() => visits[visit]?.length).toBe(route === 'network' ? 3 : 1);
    await expect(page.locator('header')).toContainText('Offline');
  }
  await page.locator('nav a[href="/settings"]').click();
  await expect(page.locator('header')).toContainText('Idle');
  await page.waitForTimeout(1700);
  expect(visits).toHaveLength(7);
  expect(visits.flat()).toEqual([
    'metrics.current',
    'network.interfaces',
    'routing.routes',
    'network.connections',
    'routing.routes',
    'services',
    'network.connections',
    'logs',
    'system.disks',
  ]);
});

test('Archive separates persisted minutes, stream gaps and failures from live metrics', async ({
  page,
  audit,
}) => {
  const calls = [];
  let mode = 'data';
  await page.route('**/metrics/archive?*', async (route) => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    calls.push(query);
    const from = Date.parse(query.from);
    const points = Array.from({ length: 360 }, (_, i) => ({
      time: from + i * 60000,
      streamId: i < 160 ? 'first' : 'second',
      mean: 30 + Math.round(10 * Math.sin(i / 15)),
      min: 8,
      max: 60,
      count: 20,
      partial: i === 0,
    })).filter((_, i) => i < 210 || i >= 220);
    await route.fulfill({
      json: {
        data:
          mode === 'broken'
            ? {}
            : { ...query, nextFrom: null, points: mode === 'empty' ? [] : points },
      },
    });
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'CPU history' }).press('Enter');
  await page.getByRole('button', { name: 'Archive', exact: true }).press('Enter');
  const panel = page.locator('app-metric-archive');
  await expect(panel).toContainText('350 / 360 minutes');
  await expect(panel).toContainText('Stream changes · 1');
  await expect(panel).toContainText('1 partial');
  await expect(panel).toContainText('10 missing');
  const chart = panel.getByRole('slider');
  await chart.press('Home');
  await expect(chart).toHaveAttribute('aria-valuetext', /20 readings · Partial minute/);
  await chart.press('ArrowRight');
  await expect(chart).not.toHaveAttribute('aria-valuetext', /Partial minute/);
  await panel.getByRole('button', { name: 'Min', exact: true }).click();
  await expect(chart).toHaveAttribute('aria-valuetext', /8%/);
  await panel.getByRole('button', { name: 'Mean', exact: true }).click();
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 941 });
    await panel.screenshot({
      path: 'tmp/design-system/archive-' + width + '.png',
      animations: 'disabled',
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await panel.getByRole('button', { name: 'Max' }).click();
  await expect(panel.getByRole('slider')).toHaveAttribute('aria-valuetext', /60%/);
  expect(calls).toHaveLength(1);
  mode = 'empty';
  await panel.getByRole('button', { name: 'Earlier' }).click();
  await expect(panel).toContainText('No archived readings');
  expect(calls[1].to).toBe(calls[0].from);
  mode = 'broken';
  await panel.getByRole('button', { name: 'Later' }).click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(page.locator('app-system-overview')).toBeVisible();
  mode = 'data';
  await panel.getByRole('button', { name: 'Retry archive' }).click();
  await expect(panel.getByRole('slider')).toBeVisible();
  await page.getByRole('button', { name: 'Recent', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Chart range' })).toBeVisible();
  expect(audit.sockets).toHaveLength(1);
});

const emptyLists = {
  dashboard: [{ units: [], runningCount: 0 }, 'No running services reported'],
  network: [
    { interfaces: [], includedInterfaceIds: [], currentAddress: null },
    'No interfaces reported',
  ],
  routes: [{ routes: [] }, 'No matching routes'],
  services: [{ units: [], runningCount: 0 }, 'No loaded services reported'],
  firewall: [{ connections: [] }, 'No matching TCP listeners'],
};

const acceptanceRoutes = [
  ['dashboard', 'metrics/current'],
  ['network', 'network/interfaces'],
  ['routes', 'routing/routes'],
  ['services', 'services'],
  ['firewall', 'network/connections'],
  ['logs', 'logs?*'],
  ['storage', 'system/disks'],
  ['settings', 'health'],
];

for (const [name, endpoint] of acceptanceRoutes) {
  test('Release checks for ' + name, async ({ page, audit }) => {
    const settings = name === 'settings';
    const logs = name === 'logs';
    const main = page.locator('main');
    const ready = settings
      ? 'Reachable'
      : logs
        ? 'No journal entries in this window.'
        : 'Demo data';
    const action = page.getByRole('button', {
      name: settings ? 'Check again' : logs ? 'Retry' : 'Refresh now',
      exact: true,
    });
    await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
    let mode = 'waiting';
    let revision = 0;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await page.route('**/api/v1/' + endpoint, async (route) => {
      if (mode === 'waiting') await gate;
      if (mode === 'offline') return route.abort('internetdisconnected');
      if (settings || logs) return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      // Changed fixtures are distinct readings even within one collector interval.
      body.data.sequence += ++revision;
      if (mode === 'ok') return route.fulfill({ response, json: body });
      const sample = name === 'dashboard' ? body.data.sections.cpu : body.data;
      if (mode === 'empty') {
        const target = name === 'dashboard' ? body.data.sections.services : sample;
        Object.assign(target.data, emptyLists[name][0]);
        return route.fulfill({ response, json: body });
      }
      sample.quality = mode;
      if (mode === 'permission_denied' || mode === 'unavailable') sample.data = null;
      await route.fulfill({ response, json: body });
    });
    async function openCategory() {
      if (settings)
        await page.getByRole('button', { name: 'Connection', exact: true }).press('Enter');
    }
    await page.setViewportSize({ width: 1672, height: 941 });
    await page.goto('/' + name, { waitUntil: 'domcontentloaded' });
    await openCategory();
    try {
      await expect(main).toContainText(
        settings ? 'Checking…' : logs ? 'Loading journal' : 'Loading the latest reading',
      );
    } finally {
      mode = 'ok';
      release();
    }
    await expect(main).toContainText(ready);
    await page.setViewportSize({ width: 320, height: 800 });
    mode = 'offline';
    await page.reload();
    await openCategory();
    await expect(main.getByRole('alert').first()).toBeVisible();
    await expect.poll(() => audit.errors[0]).toMatch(/net::ERR_INTERNET_DISCONNECTED/);
    audit.errors.shift();
    mode = 'ok';
    await action.press('Enter');
    await expect(main).toContainText(ready);
    await expect(main.getByRole('alert')).toHaveCount(0);
    if (!settings && !logs) {
      for (const [quality, message] of [
        ['partial', name === 'dashboard' ? 'Partial data' : 'Some data is missing'],
        ['stale', 'Last known values'],
        ['permission_denied', 'Access denied'],
      ]) {
        mode = quality;
        await action.press('Enter');
        await expect(main).toContainText(message, { timeout: 3000 });
      }
      if (emptyLists[name]) {
        mode = 'empty';
        await action.press('Enter');
        await expect(main).toContainText(emptyLists[name][1], { timeout: 3000 });
      }
      const missing = name === 'dashboard' ? 'Unavailable' : 'No measurement available';
      const reading = name === 'dashboard' ? main.locator('app-metric-card').first() : main;
      mode = 'unavailable';
      await action.press('Enter');
      await expect(reading).toContainText(missing);
      mode = 'ok';
      await action.press('Enter');
      await expect(reading).not.toContainText(missing);
    }
    await expect(main).toContainText(ready);
    expect(audit.sockets).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    const cdp = await page.context().newCDPSession(page);
    const tree = await cdp.send('Accessibility.getFullAXTree');
    const unnamed = tree.nodes.filter(
      (node) =>
        !node.ignored &&
        ['button', 'link', 'switch', 'checkbox', 'combobox', 'textbox'].includes(node.role.value) &&
        !node.name?.value?.trim(),
    );
    expect(unnamed.map((node) => node.role.value)).toEqual([]);
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
    console.log(name, { usedSize, nodes, jsEventListeners });
  });
}

const capture = process.env.NX_DESIGN_CAPTURE;
if (capture === 'before' || capture === 'after') {
  test('Design System comparison on a paused mock snapshot', async ({ page, audit }) => {
    const folder = 'tmp/design-system';
    const har = folder + '/mock.har';
    await page.routeFromHAR(har, {
      url: '**/api/**',
      update: capture === 'before',
      updateContent: 'embed',
    });
    await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const route of [
      'dashboard',
      'network',
      'routes',
      'services',
      'firewall',
      'logs',
      'storage',
      'settings',
    ]) {
      await page.goto('/' + route);
      await page.locator('h1').waitFor();
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1672, 820, 390, 320]) {
        await page.setViewportSize({ width, height: 941 });
        await page.screenshot({
          path: folder + '/' + capture + '/' + route + '-' + width + '.png',
          fullPage: true,
        });
        if (capture === 'after')
          expect
            .soft(await page.evaluate(() => document.documentElement.scrollWidth), route)
            .toBeLessThanOrEqual(width);
      }
    }
    expect(audit.sockets).toHaveLength(0);
  });
}

test('Design System keeps the active theme, keyboard focus and density across pages', async ({
  page,
}) => {
  const colors = new Set();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/settings');
  for (const name of ['Violet', 'Ocean', 'Mint']) {
    await page.getByRole('button', { name }).press('Enter');
    const density = page.getByRole('checkbox', { name: /Compact layout/ });
    let regular;
    for (const compact of [false, true]) {
      await density.setChecked(compact);
      await page.locator('nav a[href="/routes"]').click();
      const cards = page.locator('.summary-strip button');
      await cards.first().focus();
      await page.keyboard.press('Tab');
      await expect(cards.nth(1)).toBeFocused();
      await page.keyboard.press('Space');
      const card = cards.nth(1);
      await expect(card).toHaveAttribute('aria-pressed', 'true');
      await expect(card).toHaveCSS('outline-style', 'solid');
      await expect(card).toHaveCSS('transition-duration', '0s');
      const accent = await card.evaluate((el) => getComputedStyle(el).outlineColor);
      await expect(card).toHaveCSS('border-top-color', accent);
      colors.add(accent);
      const padding = await page
        .locator('tbody td')
        .first()
        .evaluate((el) => parseFloat(getComputedStyle(el).paddingTop));
      if (!compact) regular = padding;
      else expect(padding).toBeLessThan(regular);
      await page.keyboard.press('Shift+Tab');
      await expect(cards.first()).toBeFocused();
      await page.locator('nav a[href="/dashboard"]').click();
      await expect(page.locator('app-metric-card .icon').first()).toHaveCSS('color', accent);
      await expect(page.locator('app-progress-bar').first()).toHaveCSS('color', accent);
      await page.getByRole('button', { name: 'CPU history' }).click();
      await expect(page.getByRole('slider').first().locator('svg').last()).toHaveCSS(
        'color',
        accent,
      );
      await page.locator('nav a[href="/settings"]').click();
    }
  }
  expect(colors.size).toBe(3);
});

test('Shell search supports keyboard navigation and returns focus on Escape', async ({
  page,
  audit,
}) => {
  await page.goto('/settings');
  const search = page.getByRole('button', { name: 'Search pages' });
  await search.focus();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Search pages' });
  const field = dialog.getByRole('textbox');
  await expect(field).toBeFocused();
  await expect(dialog.getByRole('link')).toHaveCount(9);
  await page.screenshot({ path: 'tmp/design-system/search.png', animations: 'disabled' });
  await field.fill('unknown');
  await expect(dialog.getByRole('status')).toContainText('No matching');
  await field.press('Control+k');
  await expect(field).toHaveValue('unknown');
  await dialog.getByRole('button', { name: 'Clear search' }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect(dialog.getByRole('link')).toHaveCount(9);
  await page.keyboard.press('Escape');
  await expect(search).toBeFocused();
  await search.click();
  await field.fill('  sE');
  await field.press('ArrowDown');
  await expect(dialog.getByRole('link', { name: 'Processes' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(dialog.getByRole('link', { name: 'Settings' })).toBeFocused();
  expect(audit.sockets).toHaveLength(0);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('link', { name: 'Services' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/services$/);
  await page.keyboard.press('Meta+k');
  await field.fill('fire');
  await field.press('Enter');
  await expect(page).toHaveURL(/\/firewall$/);
  await page.getByRole('link', { name: 'NodeXora home' }).click();
  await expect(page.locator('nav [aria-current=page]')).toHaveText('Dashboard');
});

test('Shell separates failed HTTP checks from a live stream and preserves focus', async ({
  page,
  audit,
}) => {
  await page.route('**/api/v1/health', (route) => route.fulfill({ json: { data: null } }), {
    times: 1,
  });
  await page.goto('/dashboard');
  await expect(page.locator('header .http')).toContainText('HTTP error');
  const host = page.locator('header .host');
  await expect(host).toContainText('Live');
  await host.click();
  const info = page.getByRole('dialog', { name: 'System Info' });
  await expect(info).toContainText('The live stream is still connected');
  await page.keyboard.press('Control+k');
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await info.getByRole('button', { name: 'Recheck host' }).click();
  await expect(page.locator('header .http')).toContainText('HTTP ok');
  await expect(info).not.toContainText('HTTP check failed');
  await page.keyboard.press('Escape');
  await expect(host).toBeFocused();
  expect(audit.sockets).toHaveLength(1);
});

test('Shell groups available pages, skips navigation and restores the route on Back', async ({
  page,
}) => {
  await page.goto('/settings');
  await expect(page.locator('nav small')).toHaveText(['Monitoring', 'Management', 'System']);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await page.locator('nav a[href="/storage"]').click();
  await expect(page.locator('nav [aria-current]')).toHaveText('Storage');
  await page.goBack();
  await expect(page.locator('nav [aria-current]')).toHaveText('Settings');
});

test('Shell shares Dashboard readings and releases the stream on exit', async ({ page, audit }) => {
  await page.goto('/dashboard');
  const host = page.locator('header .host');
  await expect(host).toContainText('Live');
  await expect(page.locator('aside footer')).toContainText('GiB RAM');
  await host.click();
  const info = page.getByRole('dialog', { name: 'System Info' });
  await expect(info).toContainText('GiB');
  await expect(info).toContainText('Live stream');
  await page.screenshot({ path: 'tmp/design-system/system-info.png', animations: 'disabled' });
  await expect(info).toContainText('HTTP');
  expect(audit.gets.filter((p) => p.endsWith('/metrics/current'))).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(host).toBeFocused();
  await page.locator('nav a[href="/settings"]').click();
  await expect(host).toContainText('Idle');
  await page.locator('app-sidebar footer button').click();
  await expect.poll(() => audit.gets.filter((p) => p.endsWith('/metrics/current')).length).toBe(2);
  await expect(info).not.toContainText('Reading metrics');
  await info.getByRole('button', { name: 'Close' }).click();
  expect(audit.sockets).toHaveLength(1);
  expect(audit.sockets[0].isClosed()).toBe(true);
});

test('Shell keeps long hostnames and all navigation reachable on narrow displays', async ({
  page,
}) => {
  const hostname = 'server-' + 'long-name-'.repeat(20) + 'local';
  await page.route('**/system/info', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.hostname = hostname;
    await route.fulfill({ response, json });
  });
  await page.goto('/settings');
  await expect(page.locator('header .host')).toContainText(hostname);
  const links = page.locator('nav a');
  await expect(links).toHaveCount(9);
  await page.getByRole('checkbox', { name: 'Collapse navigation' }).press('Space');
  await expect(page.locator('app-sidebar aside')).toHaveCSS('width', '70px');
  await page.getByRole('checkbox', { name: 'Collapse navigation' }).uncheck();
  for (const width of [1672, 1101, 820, 721, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 520 });
    await expect
      .poll(() => page.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true);
    await expect(page.locator('header .settings')).toBeInViewport();
    await expect(page.locator('header .search')).toBeInViewport();
  }
  await page.locator('header .host').click();
  const info = page.getByRole('dialog');
  await expect(info).toContainText(hostname);
  expect(await info.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  for (const link of await links.all()) {
    await expect(link).toBeInViewport();
    await link.press('Enter');
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('nav [aria-current]')).toHaveCount(1);
  }
});

test('Processes filters the snapshot and never follows a reused PID', async ({ page, audit }) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  let replacement = false;
  let snapshots = 0;
  await page.route('**/api/v1/metrics/current', async (route) => {
    snapshots++;
    const response = await route.fetch();
    const json = await response.json();
    const current = json.data;
    const sample = current.sections.processes;
    current.sequence += replacement ? 2 : 1;
    sample.sequence = current.sequence;
    sample.data.processes = Array.from({ length: 15 }, (_, i) => ({
      id: 'boot:' + (120 + i) + ':' + (replacement && i === 0 ? '200' : '100'),
      pid: 120 + i,
      uid: i % 2,
      username: i % 2 ? 'operator' : null,
      name: i === 0 ? 'worker' : 'agent-' + i,
      state: i % 2 ? 'S' : 'R',
      rssBytes: 100000 * (i + 1),
      cpuPercent: i === 1 ? null : 140 - i,
      cpuReason: i === 1 ? 'First sample' : null,
      memoryPercent: 1,
      memoryReason: null,
    }));
    await route.fulfill({ response, json });
  });
  await page.goto('/processes');
  const view = page.locator('#processes');
  const list = view.locator('.entry');
  await expect(list).toHaveCount(10);
  await expect(list.first()).toContainText('140%');
  await view.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(list).toHaveCount(5);
  const search = view.getByRole('searchbox');
  await search.fill('12');
  await expect(view).toContainText('No matching processes');
  await search.fill('120');
  await expect(list).toHaveCount(1);
  await list.first().press('Enter');
  await expect(view.locator('.inspector')).toBeFocused();
  await view.getByRole('button', { name: 'Full details' }).click();
  await expect(view.locator('.identity')).toHaveText('boot:120:100');
  await page.keyboard.press('Escape');
  await expect(list.first()).toBeFocused();
  await list.first().click();
  await view.locator('.headings button').last().click();
  await expect(view.locator('.inspector')).toContainText('PID 120');
  replacement = true;
  await view.getByRole('button', { name: 'Refresh now' }).click();
  await expect(view.locator('.inspector')).toContainText('Process unavailable');
  await expect(view.locator('.entry[aria-pressed=true]')).toHaveCount(0);
  await view.getByRole('button', { name: 'Return to list' }).click();
  await view.getByRole('button', { name: 'Owners', exact: true }).click();
  await view.getByRole('searchbox').fill('operator');
  await view.getByRole('button', { name: 'Filter processes' }).click();
  await expect(list).toHaveCount(7);
  await view.getByLabel('Process state', { exact: true }).selectOption('R');
  await expect(view).toContainText('No matching processes');
  await view.getByRole('button', { name: 'Clear filters' }).click();
  await expect(list).toHaveCount(10);
  for (const width of [1672, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 941 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await list.first().click();
    await expect(view.locator('.inspector')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await view.getByRole('button', { name: 'Return to list' }).click();
  }
  expect(audit.sockets).toHaveLength(0);
  expect(snapshots).toBe(2);
});

test('Dashboard keeps network navigation specific to RX and TX history', async ({ page }) => {
  await page.goto('/dashboard');
  const history = page.locator('app-metric-history');
  const network = history.getByRole('link', { name: 'Open Network' });
  await page.getByRole('button', { name: 'CPU history' }).click();
  await expect(network).toHaveCount(0);
  await history.getByRole('combobox').selectOption('tx');
  await expect(network).toHaveAttribute('href', '/network');
  await history.getByRole('button', { name: 'Archive', exact: true }).click();
  await history.getByRole('combobox').selectOption('rx');
  await network.click();
  await expect(page).toHaveURL(/\/network$/);
});

test('Dashboard cards open history on demand, restore focus and link to server tools', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('nodexora.refreshSeconds', '0');
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          throw new Error('Denied');
        },
      },
    });
  });
  await page.goto('/dashboard');
  const main = page.locator('#dashboard');
  const history = main.locator('app-metric-history');
  await expect(history).toHaveCount(0);
  for (const [button, series] of [
    ['RAM', 'memory'],
    ['Send', 'tx'],
    ['Receive', 'rx'],
    ['Temperature', 'temperature:mock-sensor'],
    ['Swap', 'swap'],
  ]) {
    const card = main.getByRole('button', { name: button + ' history', exact: true });
    await card.press('Enter');
    await expect(history.getByRole('combobox')).toHaveValue(series);
    await expect(history).toBeFocused();
    await history.getByRole('button', { name: 'Close history' }).click();
    await expect(card).toBeFocused();
  }
  await main.getByRole('button', { name: 'Copy LAN address' }).click();
  await expect(main).toContainText('Clipboard unavailable');
  await main.getByRole('button', { name: 'System Info', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Memory');
  await page.keyboard.press('Escape');
  expect(audit.gets.filter((p) => p.endsWith('/metrics/current'))).toHaveLength(1);
  await main.getByRole('link', { name: 'Open root storage' }).click();
  await expect(page).toHaveURL(/\/storage$/);
});

test('Dashboard fits populated panels and links the selected service by scope', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1672, height: 941 });
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  const units = ['nginx', 'ssh', 'docker'].map((name, i) => ({
    name: name + '.service',
    description: ['Web server', 'Secure shell', 'Container runtime'][i],
    activeState: 'active',
    subState: 'running',
    loadState: 'loaded',
    mainPid: 100 + i,
    scope: i === 1 ? 'user' : 'system',
  }));
  const services = { scope: 'mock', units, runningCount: 3 };
  await page.route('**/metrics/current', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const s = json.data.sections;
    s.services.data = services;
    s.sessions.data = {
      scope: 'mock',
      sessionsCount: 1,
      connectedUsersCount: 1,
      partial: false,
      sessions: [
        {
          sessionId: 'c3',
          uid: 1000,
          username: 'operator',
          state: 'active',
          type: 'tty',
          service: 'login',
          remote: false,
          remoteHost: null,
          tty: 'tty1',
          seat: 'seat0',
          leaderPid: 101,
          startedAt: s.sessions.collectedAt,
          durationSeconds: 0,
          idleHint: false,
          idleSince: null,
          missingMetadataReason: 'none',
        },
      ],
    };
    s.processes.data.processes = Array.from({ length: 10 }, (_, i) => ({
      id: 'worker' + i,
      pid: 300 + i,
      uid: i,
      name: 'worker-' + i,
      state: 'R',
      rssBytes: 1000000,
      memoryPercent: 1,
      memoryReason: null,
      cpuPercent: 10 - i,
      cpuReason: null,
      username: null,
    }));
    s.cpu.data.cores = [28, 21, 19, 24].map((usedPercent, i) => ({ id: 'cpu' + i, usedPercent }));
    await route.fulfill({ response, json });
  });
  await page.route('**/api/v1/services', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.data = services;
    await route.fulfill({ response, json });
  });
  await page.route('**/services/ssh.service?*', (route) =>
    route.fulfill({ json: { data: units[1] } }),
  );
  await page.goto('/dashboard');
  const panel = page.locator('app-processes-panel');
  await expect(panel.locator('tbody tr')).toHaveCount(10);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: 'tmp/design-system/populated-dashboard.png' });
  const bottom = await page.locator('.overview').boundingBox();
  expect(bottom.y + bottom.height).toBeLessThanOrEqual(941);
  await panel.getByRole('button', { name: /Users/ }).click();
  await expect(panel).toContainText('connected users');
  await expect(panel.getByRole('cell', { name: 'operator' })).toBeVisible();
  await panel.getByRole('button', { name: 'Compact' }).click();
  await expect(panel.locator('app-cpu-cores')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Expand processes' }).click();
  await page.keyboard.press('Escape');
  await expect(panel.getByRole('button', { name: 'Expand processes' })).toBeFocused();
  const sshIcon = page
    .locator('app-active-services .list-item')
    .filter({ hasText: 'ssh.service' })
    .locator('use');
  await expect(sshIcon).toHaveAttribute('href', 'ui/icons.svg#terminal');
  await expect.poll(() => sshIcon.evaluate((icon) => icon.getBBox().width)).toBeGreaterThan(0);
  await page
    .locator('app-active-services')
    .getByRole('link', { name: /ssh.service/ })
    .click();
  await expect(page.getByRole('button', { name: 'Close user ssh.service' })).toBeVisible();
  await expect(page.locator('app-unit-detail')).toContainText('101');
});

test('Services follows a scoped deep link, restores table position and clears missing details', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  const units = Array.from({ length: 13 }, (_, i) => ({
    name: 'worker@' + i + '.service',
    scope: 'user',
    description: 'Worker ' + i,
    loadState: 'loaded',
    activeState: 'active',
    subState: i === 0 ? 'reloading' : 'running',
    mainPid: null,
  }));
  let sequence = 100,
    reads = 0;
  await page.route('**/api/v1/services', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.sequence = ++sequence;
    json.data.data = { scope: 'mock', units, runningCount: units.length - 1 };
    await route.fulfill({ response, json });
  });
  await page.route('**/api/v1/services/*', async (route) => {
    expect(new URL(route.request().url()).searchParams.get('scope')).toBe('user');
    reads++;
    if (reads === 1) return route.fulfill({ status: 403, json: {} });
    if (reads === 2) return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ json: { data: units.at(-1) } });
  });
  await page.setViewportSize({ width: 1672, height: 941 });
  await page.goto('/services?unit=worker%4012.service&scope=user');
  const main = page.locator('app-services');
  const button = (name) => main.getByRole('button', { name, exact: true });
  await expect(main.locator('.summary-strip')).toContainText('12 running · 0 exited · 1 other');
  await expect(main.locator('.pagination')).toContainText('11–13');
  await expect(main.locator('app-unit-detail')).toContainText('Access denied');
  expect(audit.errors.shift()).toMatch(/^Failed to load resource: .*403 [(]Forbidden[)]$/);
  await button('Retry details').click();
  await expect(main.locator('app-unit-detail')).toContainText('Unit unavailable');
  expect(audit.errors.shift()).toMatch(/^Failed to load resource: .*404 [(]Not Found[)]$/);
  await button('Retry details').click();
  await expect(main.locator('app-unit-detail dl')).toContainText('Unavailable');
  await button('Cards').click();
  await expect(main.locator('article.chosen')).toContainText('worker@12.service');
  await button('Table').click();
  await expect(main.locator('.pagination')).toContainText('11–13');
  await button('Close details').press('Escape');
  await expect(button('Details for user worker@12.service')).toBeFocused();
  await button('Previous').click();
  await expect(main.locator('.pagination')).toContainText('1–10');
  await button('Next').click();
  await button('Details for user worker@12.service').press('Enter');
  await expect(main.locator('app-unit-detail dl')).toBeVisible();
  units.pop();
  await button('Refresh now').click();
  await expect(main).toContainText('Unit unavailable in this snapshot');
  await expect(main.locator('app-unit-detail')).toHaveCount(0);
  expect(reads).toBe(4);
});

test('Network separates bindings and peers, keeps socket identity and opens routing by device', async ({
  page,
  audit,
}) => {
  await page.addInitScript(() => localStorage.setItem('nodexora.refreshSeconds', '0'));
  let replaced = false,
    socketReads = 0;
  await page.route('**/network/connections', async (route) => {
    socketReads++;
    const response = await route.fetch(),
      json = await response.json();
    const base = json.data.data.connections[0];
    json.data.sequence += replaced ? 100 : 0;
    json.data.data.connections = [
      base,
      {
        ...base,
        localAddress: '::1',
        remoteAddress: '::',
        remotePort: 0,
        protocol: 'udp6',
        localPort: 53,
        state: '07',
        inode: '42',
      },
      {
        ...base,
        remoteAddress: '192.0.2.3',
        remotePort: 1234,
        state: '01',
        inode: replaced ? '101' : '100',
      },
      { ...base, remoteAddress: '192.0.2.4', remotePort: 1234, state: '08', inode: '102' },
    ];
    await route.fulfill({ response, json });
  });
  await page.goto('/network?view=ports');
  const main = page.locator('app-socket-explorer');
  const view = (name) => page.getByRole('button', { name, exact: true }).click();
  await expect(main.locator('tbody tr')).toHaveCount(2);
  await view('UDP');
  await expect(main.locator('tbody')).toContainText('Bound');
  await expect(main.locator('dl')).toContainText('Loopback');
  await expect(main.locator('dl')).toContainText('Not verified');
  await main.getByRole('searchbox').fill('::1');
  await expect(main.locator('tbody tr')).toHaveCount(1);
  await view('Connections');
  await expect(main.locator('tbody tr')).toHaveCount(2);
  await main.getByLabel('Socket state').selectOption('Established');
  await main.locator('tbody button').press('Enter');
  await expect(main.locator('dl')).toContainText('192.0.2.3:1234');
  await page.keyboard.press('Escape');
  await expect(main.locator('tbody button')).toBeFocused();
  replaced = true;
  await view('Refresh now');
  await expect(main).toContainText('Socket no longer listed');
  await expect(main.locator('dl')).toHaveCount(0);
  expect(socketReads).toBe(2);
  expect(audit.sockets).toHaveLength(0);
  await view('Interfaces');
  const device = 'bridge1';
  await page.locator('.adapters').getByRole('button', { name: device, exact: true }).click();
  await expect(page.locator('.adapters .chosen button')).toHaveText(device);
  await page.getByRole('link', { name: 'Open routing' }).click();
  await expect(page.getByLabel('Filter by interface')).toHaveValue(device);
  await page.goBack();
  await expect(page.locator('.adapters .chosen button')).toHaveText(device);
});
