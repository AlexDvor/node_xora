import { describe, expect, it } from 'vitest';
import type { Sample } from '../api/resources';
import { evaluateAlert, initialAlertState, interrupt, type AlertState } from './alert-evaluation';

const rule = { threshold: 80, recovery: 70, seconds: 5 };
function read(
  state: AlertState,
  sequence: number,
  ms: number,
  value: number | null,
  changes: Partial<Sample<unknown>> = {},
  received = ms,
) {
  const at = new Date(ms).toISOString();
  return evaluateAlert(
    state,
    rule,
    {
      sequence,
      streamId: 'original',
      collectedAt: at,
      lastSuccessAt: at,
      source: 'linux',
      quality: 'ok',
      reason: null,
      data: null,
      ...changes,
    },
    value,
    received,
    10_000,
  );
}

describe('metric notification rules', () => {
  it('ignores a short spike, requires distinct high readings and recovers at the lower threshold', () => {
    const spike = read(initialAlertState, 1, 0, 80);
    expect(spike.status).toBe('pending');
    const normal = read(spike, 2, 2000, 79);
    expect(normal.status).toBe('normal');
    const pending = read(normal, 3, 3000, 81);
    expect(read(pending, 3, 9000, 81)).toBe(pending);
    expect(read(pending, 2, 9000, 99)).toBe(pending);
    expect(read(pending, 4, 7999, 81).status).toBe('pending');

    const active = read(pending, 4, 8000, 80);
    expect(active.status).toBe('active');
    const stillActive = read(active, 5, 9000, 71);
    expect(stillActive.status).toBe('active');
    const recovered = read(stillActive, 6, 10000, 70);
    expect(recovered).toMatchObject({ status: 'normal', active: false });
    expect(read(recovered, 7, 11000, 90).status).toBe('pending');
  });

  it('breaks continuity on degraded quality, transport interruption, elapsed gaps and a new stream', () => {
    const pending = read(initialAlertState, 1, 0, 90);
    for (const quality of [
      'stale',
      'warming_up',
      'partial',
      'permission_denied',
      'unavailable',
    ] as const) {
      const degraded = read(pending, 1, 1000, 90, { quality });
      expect(degraded.status).toBe('unavailable');
      expect(read(degraded, 1, 6000, 90)).toBe(degraded);
      expect(read(degraded, 2, 6000, 90).status).toBe('pending');
    }

    expect(read(pending, 2, 6000, null).status).toBe('unavailable');
    expect(read(interrupt(pending, 'waiting'), 2, 6000, 90).status).toBe('pending');
    expect(read(pending, 2, 10001, 90).status).toBe('pending');
    expect(read(pending, 2, 6000, 90, {}, 10001).status).toBe('pending');
    expect(read(pending, 1, 6000, 90, { streamId: 'restart' }).status).toBe('pending');
  });

  it('keeps an incident open across interruptions until a fresh recovery reading arrives', () => {
    const pending = read(initialAlertState, 1, 0, 90);
    const active = read(pending, 2, 5000, 90);
    const unavailable = read(active, 2, 6000, 50, { quality: 'stale' });
    expect(unavailable).toMatchObject({ status: 'unavailable', active: true });

    const resumed = read(interrupt(unavailable, 'waiting'), 1, 7000, 90, { streamId: 'restart' });
    expect(resumed).toMatchObject({ status: 'active', active: true });
    expect(read(resumed, 2, 8000, 65, { streamId: 'restart' }).active).toBe(false);
  });
});
