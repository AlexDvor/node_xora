import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { environment } from '../environments/environment';
import { Preferences } from './core/settings/preferences';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { routes } from './app.routes';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes), provideHttpClientTesting()],
    }).compileComponents();
  });

  it('renders the four new routes with live delivery paused', async () => {
    TestBed.inject(Preferences).set(0);
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    const router = TestBed.inject(Router);
    const base = environment.apiBaseUrl;
    fixture.detectChanges();
    http.expectOne(base + '/health').flush({ data: { status: 'ok' } });
    http
      .expectOne(base + '/system/info')
      .flush({ data: { hostname: 'host-test', os: { name: 'Debian' } } });
    const visit = async (path: string, endpoint: string, data: unknown, expected: string) => {
      await router.navigateByUrl('/' + path);
      fixture.detectChanges();
      if (endpoint)
        http.expectOne(base + endpoint).flush({ data: { source: 'mock', quality: 'ok', data } });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('main').textContent).toContain(expected);
    };
    await visit(
      'routes',
      '/routing/routes',
      { routes: [{ destination: 'test-route', multipath: [] }] },
      'test-route',
    );
    await visit(
      'firewall',
      '/network/connections',
      {
        connections: [
          { protocol: 'tcp', state: '0A', localPort: 1234 },
          { protocol: 'tcp', state: '01', localPort: 5678 },
        ],
      },
      '1234',
    );
    expect(fixture.nativeElement.querySelector('main').textContent).not.toContain('5678');
    await visit(
      'storage',
      '/system/disks',
      { usedPercent: 25, totalBytes: 1024 ** 3, freeBytes: 0, availableBytes: 0, usedBytes: 0 },
      '25.0%',
    );
    await visit('settings', '', null, 'host-test');
    http.verify();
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
