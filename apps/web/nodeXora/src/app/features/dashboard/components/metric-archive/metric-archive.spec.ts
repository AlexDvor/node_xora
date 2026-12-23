import { TestBed } from '@angular/core/testing';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { MetricArchive } from './metric-archive';

it('freezes archive time, cancels navigation and rejects wrong or duplicate points', () => {
  TestBed.configureTestingModule({ providers: [provideHttpClientTesting()] });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(MetricArchive);
  const view = fixture.componentInstance;
  const request = () => http.expectOne((r) => r.url.endsWith('/metrics/archive'));
  fixture.componentRef.setInput('series', 'cpu');
  fixture.componentRef.setInput('end', Date.now());
  fixture.componentRef.setInput('unit', '%');
  fixture.detectChanges();
  const first = request();
  fixture.componentRef.setInput('end', Date.now() + 120000);
  fixture.detectChanges();
  expect(first.cancelled).toBe(false);
  http.verify();
  view.offset.set(6);
  fixture.detectChanges();
  expect(first.cancelled).toBe(true);
  const second = request();
  const item = {
    time: view.from(),
    streamId: 'x',
    mean: 12,
    min: 10,
    max: 14,
    count: 5,
    partial: false,
  };
  const body = {
    series: 'cpu',
    from: second.request.params.get('from'),
    to: second.request.params.get('to'),
    nextFrom: null,
  };
  second.flush({ data: { ...body, points: [item, item] } });
  expect(view.error()).toContain('format');
  view.refresh();
  fixture.detectChanges();
  const third = request();
  third.flush({
    data: {
      ...body,
      series: 'swap',
      from: third.request.params.get('from'),
      to: third.request.params.get('to'),
      points: [],
    },
  });
  expect(view.error()).toContain('format');
  fixture.destroy();
  http.verify();
});
