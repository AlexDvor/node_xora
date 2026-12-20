import { TestBed } from '@angular/core/testing';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { MetricHistory } from './metric-history';
import { Sources } from '../../history';

it('cancels the old range, keeps incoming readings and never loops after a 400', () => {
  TestBed.configureTestingModule({ providers: [provideHttpClientTesting()] });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(MetricHistory);
  const panel = fixture.componentInstance;
  const request = () => http.expectOne((r) => r.url.endsWith('/metrics/history'));
  const update = (streamId: string, sequence: number) => {
    const time = sequence * 2000;
    const empty = {
      streamId,
      sequence,
      quality: 'unavailable' as const,
      collectedAt: new Date(time).toISOString(),
      lastSuccessAt: null,
      reason: null,
      source: 'mock' as const,
      data: null,
    };
    const sources: Sources = {
      memory: empty,
      network: empty,
      swap: empty,
      temperature: empty,
      cpu: {
        ...empty,
        quality: 'ok',
        data: { totalPercent: sequence, bootId: 'boot', cores: [], windowSeconds: 2 },
      },
    };
    fixture.componentRef.setInput('sources', sources);
    fixture.componentRef.setInput('end', time);
    fixture.detectChanges();
  };
  fixture.componentRef.setInput('seconds', 5);
  fixture.componentRef.setInput('name', 'cpu');
  update('a', 1);
  const first = request();
  panel.minutes.set(15);
  fixture.detectChanges();
  expect(first.cancelled).toBe(true);
  const second = request();
  update('a', 2);
  second.flush(null, { status: 400, statusText: 'Invalid' });
  fixture.detectChanges();
  expect(panel.error()).toContain('parameters');
  update('a', 3);
  expect(panel.points().map((p) => p.value)).toEqual([1, 2, 3]);
  http.verify();
  update('b', 1);
  expect(panel.points().map((p) => p.value)).toEqual([1]);
  const restarted = request();
  fixture.destroy();
  expect(restarted.cancelled).toBe(true);
  http.verify();
});
