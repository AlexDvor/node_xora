import { TestBed } from '@angular/core/testing';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { UnitDetail } from './unit-detail';
import { validUnit, isRunning } from '../../../../core/api/activity-api';

const unit = {
  scope: 'user' as const,
  name: 'worker@1.service',
  description: 'Worker',
  loadState: 'loaded',
  activeState: 'active',
  subState: 'exited',
  mainPid: null,
};
it('checks unit names and distinguishes an active unit from a running process', () => {
  expect(validUnit(unit.name)).toBe(true);
  expect(validUnit('../example.service')).toBe(false);
  expect(validUnit('a'.repeat(250) + '.service')).toBe(false);
  expect(isRunning(unit)).toBe(false);
  expect(isRunning({ ...unit, subState: 'running' })).toBe(true);
});
it('keeps unavailable details local and rejects data from another scope', () => {
  TestBed.configureTestingModule({ providers: [provideHttpClientTesting()] });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(UnitDetail);
  fixture.componentRef.setInput('unit', unit);
  const request = () => {
    fixture.detectChanges();
    return http.expectOne(
      (r) => r.url.endsWith('/services/worker%401.service') && r.params.get('scope') === 'user',
    );
  };
  request().flush(
    { error: { code: 'SERVICE_NOT_FOUND' } },
    { status: 404, statusText: 'Not found' },
  );
  expect(fixture.componentInstance.error()).toContain('no longer loaded');
  fixture.componentInstance.revision.set(1);
  request().flush({ data: { ...unit, scope: 'system' } });
  expect(fixture.componentInstance.result()).toBeNull();
  expect(fixture.componentInstance.error()).toBeTruthy();
  fixture.componentInstance.revision.set(2);
  const pending = request();
  fixture.destroy();
  expect(pending.cancelled).toBe(true);
  http.verify();
});
