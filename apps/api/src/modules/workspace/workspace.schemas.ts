import {
  array,
  boolean,
  count,
  object,
  responses,
  string,
  timestamp,
} from '../../common/schemas/monitoring.schema.js';
import { errorSchema } from '../../common/schemas/error.schema.js';

const path = { ...string, maxLength: 1024 };
const optionalPath = { type: 'object', additionalProperties: false, properties: { path } };
const errors = { 401: errorSchema, 403: errorSchema, 413: errorSchema, 415: errorSchema };
const properties = { path, name: string, modifiedAt: timestamp, size: count };
const entry = object({
  name: string,
  kind: { type: 'string', enum: ['folder', 'file'] },
  modifiedAt: timestamp,
  size: { ...count, nullable: true },
  preview: boolean,
});

export const workspaceSchemas = {
  list: {
    tags: ['Workspace'],
    summary: 'List visible entries in the approved read-only workspace',
    querystring: optionalPath,
    response: {
      ...responses(object({ path, entries: array(entry), truncated: boolean })),
      ...errors,
    },
  },
  preview: {
    tags: ['Workspace'],
    summary: 'Preview an approved UTF-8 text file',
    querystring: object({ path: { ...path, minLength: 1 } }),
    response: { ...responses(object({ ...properties, content: string })), ...errors },
  },
};
