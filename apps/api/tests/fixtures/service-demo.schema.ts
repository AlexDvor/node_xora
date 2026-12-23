import {
  boolean,
  nullableString,
  noQuery,
  object,
  responses,
  string,
} from '../../src/common/schemas/monitoring.schema.js';
import { serviceActions, testUnit } from '../../src/modules/administration/service-action.types.js';

const identity = {
  server: { const: testUnit.server },
  unit: { const: testUnit.unit },
  scope: { const: testUnit.scope },
};
const action = { type: 'string', enum: serviceActions };
const state = object({ active: boolean, invocation: nullableString });
const id = { type: 'string', pattern: '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$' };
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
  action: { anyOf: [action, { type: 'null' }] },
  result,
});
const base = { tags: ['Local service actions demo'], querystring: noQuery };

export const serviceDemoSchemas = {
  snapshot: {
    ...base,
    summary: 'Read the simulated service and latest audited action',
    response: responses(snapshot),
  },
  preview: {
    ...base,
    summary: 'Preview one action on the simulated service',
    body: object({ action }),
    response: responses(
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
    ...base,
    summary: 'Confirm one simulated service action by preview ID',
    params: object({ id }),
    body: object({}),
    response: responses(snapshot),
  },
};
