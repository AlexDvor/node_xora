import {
  array,
  noQuery,
  object,
  responses,
  string,
  timestamp,
} from '../../common/schemas/monitoring.schema.js';
import { errorSchema } from '../../common/schemas/error.schema.js';

const rule = object({
  to: string,
  from: string,
  action: { ...string, enum: ['ALLOW', 'DENY', 'REJECT', 'LIMIT'] },
  direction: { ...string, enum: ['IN', 'OUT', 'FWD'] },
});

export const firewallStatusSchema = {
  tags: ['Firewall'],
  summary: 'Read the most recent UFW status report',
  querystring: noQuery,
  response: {
    ...responses(
      object({
        state: { ...string, enum: ['active', 'disabled', 'unavailable', 'denied', 'stale'] },
        source: { ...string, const: 'ufw' },
        collectedAt: { ...timestamp, nullable: true },
        defaults: {
          ...object({ incoming: string, outgoing: string, routed: string }),
          nullable: true,
        },
        rules: array(rule),
      }),
    ),
    401: errorSchema,
    403: errorSchema,
  },
};
