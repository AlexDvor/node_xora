import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { environment } from '../environments/environment';
import { Preferences } from './core/settings/preferences';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { routes } from './app.routes';
import { MonitorStream } from './core/realtime/monitor-stream';
import { Socket } from './core/api/socket.fixture.spec-helper';
import { App } from './app';

function openMonitoring(root: HTMLElement) {
  const categories = root.querySelectorAll<HTMLButtonElement>(
    'nav[aria-label="Settings categories"] button',
  );
  Array.from(categories)
    .find((button) => button.textContent.trim() === 'Monitoring')!
    .click();
}

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes), provideHttpClientTesting()],
    }).compileComponents();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('releases Storage on exit and subscribes using the interval selected in Settings', async () => {
    vi.stubGlobal('WebSocket', Socket);
    TestBed.inject(Preferences).reset();
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    const http = TestBed.inject(HttpTestingController);
    const base = environment.apiBaseUrl;
    fixture.detectChanges();
    http.expectOne(base + '/health').flush({ data: { status: 'ok' } });
    http.expectOne(base + '/system/info').flush(null, { status: 503, statusText: 'Unavailable' });
    const storage = async () => {
      await router.navigateByUrl('/storage');
      fixture.detectChanges();
      const request = http.expectOne(base + '/system/disks');
      const socket = Socket.current;
      socket.readyState = 1;
      socket.onopen();
      return { socket, request };
    };
    const first = await storage();
    expect(first.socket.sent[0].intervalSeconds).toBe(5);
    await router.navigateByUrl('/settings');
    fixture.detectChanges();
    expect(first.request.cancelled).toBe(true);
    expect(first.socket.close).toHaveBeenCalledOnce();
    expect(TestBed.inject(MonitorStream).status()).toBe('idle');
    const root: HTMLElement = fixture.nativeElement;
    openMonitoring(root);
    fixture.detectChanges();
    const buttons = root.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Refresh interval"] button',
    );
    Array.from(buttons)
      .find((b) => b.textContent.trim() === '2 s')!
      .click();
    fixture.detectChanges();
    expect(Socket.current).toBe(first.socket);
    const second = await storage();
    expect(second.socket).not.toBe(first.socket);
    expect(second.socket.sent.map((m) => m.intervalSeconds)).toEqual([2]);
    fixture.destroy();
    expect(second.request.cancelled).toBe(true);
    expect(second.socket.close).toHaveBeenCalledOnce();
    http.verify();
  });

  it('renders the four new routes with live delivery paused', async () => {
    TestBed.inject(Preferences).set(0);
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    const router = TestBed.inject(Router);
    const base = environment.apiBaseUrl;
    fixture.detectChanges();
    http.expectOne(base + '/health').flush({ data: { status: 'ok' } });
    http.expectOne(base + '/system/info').flush({
      data: {
        hostname: 'host-test',
        os: { id: 'debian', name: 'Debian', version: null },
        source: 'mock',
        kernel: 'demo',
        architecture: 'mock',
        logicalCpuCount: 2,
        physicalCoreCount: null,
        cpuModel: null,
        collectedAt: new Date().toISOString(),
      },
    });
    const meta = {
      streamId: 'mock',
      sequence: 1,
      collectedAt: new Date().toISOString(),
      lastSuccessAt: null,
      reason: null,
    };
    const route = { table: 'main', protocol: null, metric: null, interface: null, gateway: null };
    const socket = { remoteAddress: '0.0.0.0', remotePort: 0, uid: 1000, inode: '1' };
    const visit = async (path: string, endpoint: string, data: unknown, expected: string) => {
      await router.navigateByUrl('/' + path);
      fixture.detectChanges();
      if (endpoint)
        http
          .expectOne(base + endpoint)
          .flush({ data: { ...meta, source: 'mock', quality: 'ok', data } });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('main').textContent).toContain(expected);
    };
    await visit(
      'routes',
      '/routing/routes',
      {
        routes: [
          { ...route, family: 'IPv4', destination: 'test-route', multipath: [] },
          {
            ...route,
            family: 'IPv6',
            destination: '::/0',
            multipath: [
              { gateway: 'fe80::a', interface: 'eth0', weight: null },
              { gateway: 'fe80::b', interface: 'eth1', weight: null },
            ],
          },
        ],
      },
      'test-route',
    );
    const root: HTMLElement = fixture.nativeElement;
    const filter = (index: number) => {
      root.querySelectorAll<HTMLButtonElement>('.summary-strip button')[index].click();
      fixture.detectChanges();
    };
    expect(root.querySelectorAll('app-route-path .path').length).toBe(2);
    filter(3);
    expect(root.querySelector('tbody')?.textContent).not.toContain('test-route');
    expect(root.querySelector('tbody')?.textContent).toContain('fe80::b');
    root.querySelector<HTMLButtonElement>('.table-tools button')!.click();
    fixture.detectChanges();
    expect(root.querySelector('tbody')?.textContent).toContain('test-route');
    await visit(
      'firewall',
      '/network/connections',
      {
        scope: 'mock',
        truncated: false,
        connections: [
          { ...socket, protocol: 'tcp', state: '0A', localAddress: '127.0.0.1', localPort: 1234 },
          {
            ...socket,
            protocol: 'tcp6',
            state: '0A',
            localAddress: '0000:0000:0000:0000:0000:0000:0000:0000',
            localPort: 4321,
          },
          { ...socket, protocol: 'tcp', state: '01', localAddress: '127.0.0.1', localPort: 5678 },
        ],
      },
      '1234',
    );
    expect(fixture.nativeElement.querySelector('main').textContent).not.toContain('5678');
    filter(1);
    expect(root.querySelector('tbody')?.textContent).toContain('4321');
    expect(root.querySelector('tbody')?.textContent).not.toContain('1234');
    expect(root.textContent).toContain('Source unavailable');
    await visit(
      'storage',
      '/system/disks',
      {
        device: 'mock',
        filesystem: 'mock',
        readOnly: false,
        mountPoint: '/',
        usedPercent: 25,
        totalBytes: 1024,
        freeBytes: 768,
        availableBytes: 700,
        usedBytes: 256,
      },
      '25.0%',
    );
    await visit('settings', '', null, 'host-test');
    http.verify();
    localStorage.clear();
  });

  it('updates the shared interval, resumes after a reload and allows cancelling a reset', async () => {
    const prefs = TestBed.inject(Preferences);
    prefs.reset();
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    fixture.detectChanges();
    await router.navigateByUrl('/settings');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const click = (selector: string) => {
      root.querySelector<HTMLElement>(selector)!.click();
      fixture.detectChanges();
    };
    openMonitoring(root);
    fixture.detectChanges();
    click('[aria-label="Refresh interval"] button:last-child');
    expect(prefs.seconds()).toBe(30);
    click('.categories button[aria-expanded]');
    click('.confirmation button:first-child');
    expect(prefs.seconds()).toBe(30);
    click('#settings-panel input');
    const stored = new Preferences();
    expect(stored.seconds()).toBe(0);
    stored.toggleUpdates();
    expect(stored.seconds()).toBe(30);
    click('.categories button[aria-expanded]');
    click('.confirmation button:last-child');
    expect(prefs.seconds()).toBe(5);
    localStorage.clear();
  });

  it('stores appearance, supports reset and honors notification preferences', () => {
    const prefs = TestBed.inject(Preferences);
    prefs.reset();
    const fixture = TestBed.createComponent(App);
    const status = TestBed.inject(MonitorStream).status;
    prefs.update({ accent: 'Mint', compact: true, disconnect: false });
    fixture.detectChanges();
    expect(fixture.nativeElement.dataset.accent).toBe('Mint');
    expect(new Preferences().options().compact).toBe(true);
    status.set('offline');
    fixture.detectChanges();
    expect(fixture.componentInstance.notice()).toBe('');
    status.set('connected');
    fixture.detectChanges();
    expect(fixture.componentInstance.notice()).toContain('restored');
    prefs.reset();
    expect(new Preferences().options().accent).toBe('Violet');
    localStorage.clear();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('redirects the root URL to the dashboard', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/');
    await fixture.whenStable();
    expect(router.url).toBe('/dashboard');
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Dashboard');
  });
});
