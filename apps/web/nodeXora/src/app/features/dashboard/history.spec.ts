import { History, historyParams, Series } from '../../core/api/history';
import { geometry } from '../../shared/ui/sparkline/sparkline';
import { mergePoints } from './history';

describe('Dashboard history', () => {
  it('fits a complete 15-minute range in the server budget even on a wide display', () => {
    const names: Series[] = [
      'cpu',
      'memory',
      'swap',
      'rx',
      'tx',
      'temperature:a',
      'temperature:b',
      'temperature:c',
    ];
    for (let n = 1; n <= 8; n++) {
      const p = historyParams(names.slice(0, n), 0, 900000, 4000);
      const seconds = Number(p.get('resolutionSeconds'));
      expect((Math.floor(900 / seconds) + 1) * n).toBeLessThanOrEqual(1000);
      expect(p.get('from')).toBe('1970-01-01T00:00:00.000Z');
      expect(p.get('to')).toBe('1970-01-01T00:15:00.000Z');
      if (n === 5) expect(seconds).toBe(5);
    }
    expect(historyParams(['cpu'], 0, 900000, 100).get('resolutionSeconds')).toBe('19');
    expect(() => historyParams([...names, 'temperature:d'], 0, 900000, 100)).toThrow();
    expect(() => historyParams(['cpu', 'cpu'], 0, 900000, 100)).toThrow();
    expect(() => historyParams(['cpu'], 1, 1, 100)).toThrow();
    expect(() => historyParams(['cpu'], 0, 900001, 100)).toThrow();
  });
  it('keeps the bucket mean at its actual observation time and rejects overlap and old streams', () => {
    const history: History = {
      streamId: 'one',
      retentionSeconds: 900,
      persistent: false,
      availableSeries: ['cpu'],
      series: [
        {
          name: 'cpu',
          availableFrom: null,
          availableTo: null,
          insufficientHistory: true,
          points: [
            {
              windowStart: new Date(0).toISOString(),
              collectedAt: new Date(3000).toISOString(),
              sequence: 3,
              mean: 10,
              min: 5,
              max: 18,
              quality: 'ok',
            },
          ],
        },
      ],
    };
    const live = [
      { time: 3000, sequence: 3, value: 15 },
      { time: 5000, sequence: 4, value: 0 },
    ];
    expect(mergePoints(history, 'one', 'cpu', live, 0)).toEqual([
      { time: 3000, sequence: 3, value: 10 },
      live[1],
    ]);
    expect(mergePoints(history, 'one', 'cpu', live, 4000)).toEqual([live[1]]);
    expect(mergePoints(history, 'one', 'cpu', live, 0, 'max')).toEqual([
      { time: 3000, sequence: 3, value: 18 },
      live[1],
    ]);
    expect(mergePoints(history, 'one', 'cpu', live, 4000, 'max')).toEqual([live[1]]);
    expect(mergePoints(history, 'two', 'cpu', [], 0)).toEqual([]);
    expect(mergePoints(history, 'one', 'memory', [], 0)).toEqual([]);
  });
  it('plots constant values and isolated points and breaks at null and missing intervals', () => {
    const plot = (values: (number | null)[]) =>
      geometry(
        values.map((value, i) => ({ time: i * 2, value })),
        0,
        10,
        3,
        '°C',
      );
    expect(plot([]).path).toBe('');
    expect(plot([0]).marks).toEqual([{ time: 0, value: 0, x: 0, y: 50 }]);
    expect(plot([2, 2, null, 2]).path).toBe('M0.00 50.00h0L200.00 50.00M600.00 50.00h0');
    expect(
      geometry(
        [
          { time: 0, value: 0 },
          { time: 10, value: 2 },
        ],
        0,
        10,
        3,
        '%',
      ).path,
    ).not.toContain('L');
  });
});
