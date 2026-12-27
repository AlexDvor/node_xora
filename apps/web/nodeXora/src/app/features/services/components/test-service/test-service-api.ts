import { inject, Injectable } from '@angular/core';
import { flag, nullable, oneOf, shape, text } from '../../../../core/api/decoders';
import type { Guard } from '../../../../core/api/decoders';
import { HttpApi } from '../../../../core/api/http-api';
import { environment } from '../../../../../environments/environment';

const endpoint = environment.protectedAccess ? '/admin/service' : '/local-demo/service';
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
const snapshotFields = {
  target: shape(identity),
  state,
  action: nullable(action),
  result: nullable(result),
};
const protectedSnapshot = shape({ ...snapshotFields, blocked: flag });
const demoSnapshot = shape(snapshotFields);
const preview = shape({
  id,
  target: shape({ ...identity, action }),
  before: state,
  impact: text,
  verification: text,
});

export type TestServiceSnapshot = Decoded<typeof demoSnapshot> & { blocked?: boolean };
export type TestServicePreview = Decoded<typeof preview>;

@Injectable({ providedIn: 'root' })
export class TestServiceApi {
  private readonly http = inject(HttpApi);

  status(id?: string) {
    return this.http.get<TestServiceSnapshot>(
      environment.protectedAccess && id ? endpoint + '/' + id : endpoint,
      environment.protectedAccess ? protectedSnapshot : demoSnapshot,
    );
  }

  preview(action: ServiceAction) {
    const target = { server: 'local', scope: 'user', unit: 'nodexora-f13-test.service' };
    return this.http.post(endpoint + '/preview', preview, {
      action,
      ...(environment.protectedAccess ? target : {}),
    });
  }

  confirm(preview: TestServicePreview) {
    return this.http.post<TestServiceSnapshot>(
      endpoint + '/' + preview.id + '/confirm',
      environment.protectedAccess ? protectedSnapshot : demoSnapshot,
    );
  }

  reconcile(id: string) {
    return this.http.post(endpoint + '/' + id + '/reconcile', protectedSnapshot);
  }
}
