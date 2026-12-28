import {
  array,
  boolean,
  count,
  noQuery,
  nullableString,
  object,
  responses,
  strings,
  timestamp,
} from '../../common/schemas/monitoring.schema.js';
import { errorSchema } from '../../common/schemas/error.schema.js';

const listener = object({
  address: nullableString,
  port: { ...count, minimum: 1, maximum: 65_535 },
  tls: boolean,
  default: boolean,
});
const site = object({
  names: strings,
  listeners: array(listener),
  hasIncludes: boolean,
  modifiedAt: timestamp,
});

export const nginxSiteSchema = {
  tags: ['Nginx'],
  summary: 'Read declared metadata for the approved Nginx site on disk',
  querystring: noQuery,
  response: {
    ...responses(object({ site: { ...site, nullable: true } })),
    401: errorSchema,
    403: errorSchema,
  },
};
