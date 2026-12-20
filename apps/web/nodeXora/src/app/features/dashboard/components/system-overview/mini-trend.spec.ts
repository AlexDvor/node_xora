import { TestBed } from '@angular/core/testing';
import { MiniTrend } from './mini-trend';

it('draws only consecutive readings from the same sensor and server stream', () => {
  const fixture = TestBed.createComponent(MiniTrend);
  const ref = fixture.componentRef;
  ref.setInput('seconds', 5);
  ref.setInput('unit', '°C');
  const read = (sequence: number, value: number | null, series = 'package', streamId = 'a') => {
    ref.setInput('sample', {
      sequence,
      streamId,
      collectedAt: new Date(sequence * 10000).toISOString(),
    });
    ref.setInput('value', value);
    ref.setInput('series', series);
    fixture.detectChanges();
    return fixture.componentInstance.path();
  };
  expect(read(1, 41)).toBeNull();
  expect(read(2, 42)?.marks).toHaveLength(2);
  read(3, null);
  read(4, 43);
  expect(read(5, 40)?.path.match(/M/g)).toHaveLength(2);
  expect(read(6, 39, 'core')).toBeNull();
  expect(read(7, 42, 'core')?.marks).toHaveLength(2);
  expect(read(8, 41, 'core', 'b')).toBeNull();
});
