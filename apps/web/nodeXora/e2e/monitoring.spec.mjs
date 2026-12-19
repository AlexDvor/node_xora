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
    '/api/v1/metrics/current',
    '/api/v1/metrics/history',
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
      expect(audit.sockets).toHaveLength(1);
      expect(audit.gets.filter((p) => p.endsWith('/metrics/history'))).toHaveLength(1);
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
  const panel = page.locator('app-metric-history');
  const chart = panel.getByRole('slider');
  await expect(chart).toHaveAttribute('aria-valuemax', '145');
  const d = await chart.locator('path').getAttribute('d');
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
  await group.getByRole('button', { name: /^Running/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('system');
  await group.getByRole('button', { name: /Active, not running/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('user');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  const expand = page.getByRole('button', { name: 'Details for user worker@1.service' });
  await expand.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('app-unit-detail')).toContainText('222');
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
  await expect(row).toContainText('UID 0');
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
  await expect(page.locator('app-bandwidth')).toContainText('Receive (RX)');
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
  await page.getByRole('link', { name: '2001:db8::/64' }).click();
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
