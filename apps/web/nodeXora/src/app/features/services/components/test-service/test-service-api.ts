import { inject, Injectable } from '@angular/core';
import { flag, nullable, oneOf, shape, text } from '../../../../core/api/decoders';
import type { Guard } from '../../../../core/api/decoders';
import { HttpApi } from '../../../../core/api/http-api';

const endpoint = '/local-demo/service';
const id: Guard<string> = (value): value is string =>
  text(value) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
export const serviceActions = ['start', 'stop', 'restart'] as const;
export type ServiceAction = (typeof serviceActions)[number];
const action = oneOf(...serviceActions);
const identity = {
  server: oneOf('local'),
  scope: oneOf('user'),
  unit: oneOf('nodexora-f13-test.service'),
};
const state = shape({ active: flag, invocation: nullable(text) });
const pending = shape({ id, status: oneOf('pending') });
const verified = shape({ id, status: oneOf('verified'), invocation: nullable(text) });
const unknown = shape({ id, status: oneOf('unknown'), reason: text });
type Decoded<G> = G extends Guard<infer T> ? T : never;
type Result = Decoded<typeof pending | typeof verified | typeof unknown>;
const result: Guard<Result> = (value): value is Result =>
  pending(value) || verified(value) || unknown(value);
const snapshot = shape({
  target: shape(identity),
  state,
  action: nullable(action),
  result: nullable(result),
});
const preview = shape({
  id,
  target: shape({ ...identity, action }),
  before: state,
  impact: text,
  verification: text,
});

export type TestServiceSnapshot = Decoded<typeof snapshot>;
export type TestServicePreview = Decoded<typeof preview>;

@Injectable({ providedIn: 'root' })
export class TestServiceApi {
  private readonly http = inject(HttpApi);

  status() {
    return this.http.get(endpoint, snapshot);
  }

  preview(action: ServiceAction) {
    return this.http.post(endpoint + '/preview', preview, { action });
  }

  confirm(preview: TestServicePreview) {
    return this.http.post(endpoint + '/' + preview.id + '/confirm', snapshot);
  }
}
