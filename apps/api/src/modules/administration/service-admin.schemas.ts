import {
  array,
  boolean,
  nullableString,
  object,
  responses,
  string,
  timestamp,
} from '../../common/schemas/monitoring.schema.js';
import { errorSchema } from '../../common/schemas/error.schema.js';
import { auditOutcomes } from './service-action-audit.js';
import { serviceActions, testUnit } from './service-action.types.js';

export const serviceRoot = '/api/v1/admin/service';
export const auditRoot = '/api/v1/audit';
export const serviceWrites = [
  serviceRoot + '/preview',
  serviceRoot + '/:id/confirm',
  serviceRoot + '/:id/reconcile',
];
const identity = {
  server: { const: testUnit.server },
  scope: { const: testUnit.scope },
  unit: { const: testUnit.unit },
};
const action = { type: 'string', enum: serviceActions };
const state = object({ active: boolean, invocation: nullableString });
const id = { type: 'string', pattern: '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$' };
const params = object({ id });
const codes = (value: unknown) => ({ ...responses(value), 401: errorSchema, 403: errorSchema });
const result = {
  anyOf: [
    object({ id, status: { const: 'pending' } }),
    object({ id, status: { const: 'verified' }, invocation: nullableString }),
    object({ id, status: { const: 'unknown' }, reason: string }),
    { type: 'null' },
  ],
};
const snapshot = object({
  target: object(identity),
  state,
  blocked: boolean,
  action: { ...action, nullable: true },
  result,
});
const summary = object({
  id,
  actor: string,
  at: timestamp,
  action: { ...action, nullable: true },
  target: { ...object(identity), nullable: true },
  status: { type: 'string', enum: auditOutcomes },
});
const detail = object({
  summary,
  timeline: array(
    object({
      at: timestamp,
      kind: { type: 'string', enum: ['intent', 'result', 'reconciliation', 'rejected'] },
      reason: nullableString,
    }),
  ),
});
const cursor = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const tagged = (summary: string) => ({ tags: ['Service administration'], summary });

export const serviceSchemas = {
  snapshot: {
    ...tagged('Get the approved test service and latest operation'),
    response: codes(snapshot),
  },
  preview: {
    ...tagged('Preview a test service action'),
    body: object({
      action: { ...string, maxLength: 24 },
      server: { ...string, maxLength: 80 },
      scope: { ...string, maxLength: 16 },
      unit: { ...string, maxLength: 128 },
    }),
    response: codes(
      object({
        id,
        target: object({ ...identity, action }),
        before: state,
        impact: string,
        verification: string,
      }),
    ),
  },
  confirm: {
    ...tagged('Confirm an audited action once'),
    params,
    body: object({}),
    response: codes(snapshot),
  },
  status: { ...tagged('Read an operation by ID'), params, response: codes(snapshot) },
  reconcile: {
    ...tagged('Reconcile one outcome without submitting a systemd command'),
    params,
    body: object({}),
    response: codes(snapshot),
  },
  auditList: {
    ...tagged('List the operator audit log'),
    querystring: {
      type: 'object',
      additionalProperties: false,
      properties: {
        before: cursor,
        status: { type: 'string', enum: auditOutcomes },
        q: { type: 'string', maxLength: 80 },
      },
    },
    response: codes(object({ items: array(summary), next: { ...cursor, nullable: true } })),
  },
  auditDetail: { ...tagged('Read the redacted audit timeline'), params, response: codes(detail) },
};
