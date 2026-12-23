import type { Sample } from '../api/resources';
import type { AlertRule } from '../settings/notification-rules';

type Reading = Pick<Sample<unknown>, 'streamId' | 'sequence' | 'source'> & {
  at: number;
  received: number;
  value: number;
};

export interface AlertState {
  status: 'waiting' | 'unavailable' | 'normal' | 'pending' | 'active';
  active: boolean;
  reading?: Reading;
  since?: number;
}

export const initialAlertState: AlertState = { status: 'waiting', active: false };

export function interrupt(state: AlertState, status: 'waiting' | 'unavailable'): AlertState {
  if (state.status === status) return state;
  return { ...state, status, since: undefined };
}

export function evaluateAlert(
  state: AlertState,
  rule: AlertRule,
  sample: Sample<unknown>,
  value: number | null,
  received: number,
  maxGap: number,
): AlertState {
  const previous = state.reading;
  const sameStream = previous?.streamId === sample.streamId;
  if (sameStream && sample.sequence < previous.sequence) return state;

  const at = Date.parse(sample.collectedAt ?? '');
  if (sample.quality !== 'ok' || value === null || !Number.isFinite(at)) {
    return interrupt(state, 'unavailable');
  }
  if (sameStream && sample.sequence === previous.sequence) return state;

  const reading: Reading = {
    streamId: sample.streamId,
    sequence: sample.sequence,
    source: sample.source,
    at,
    received,
    value,
  };
  if (state.active) {
    const active = value > rule.recovery;
    return { status: active ? 'active' : 'normal', active, reading };
  }

  if (value < rule.threshold) return { status: 'normal', active: false, reading };

  const continuous =
    sameStream &&
    reading.source === previous.source &&
    at >= previous.at &&
    at - previous.at <= maxGap &&
    received - previous.received <= maxGap;
  const since = (continuous ? state.since : undefined) ?? at;
  const active = at - since >= rule.seconds * 1000;
  return { status: active ? 'active' : 'pending', active, reading, since };
}
