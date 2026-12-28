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
import { fileActions, maximumLimits, minimumLimits } from './workspace-actions.js';

const path = { ...string, maxLength: 1024 };
const location = { ...string, pattern: '^(workspace|system|disk-[a-f0-9]{32})$' };
const optionalPath = {
  type: 'object',
  additionalProperties: false,
  properties: { path, cursor: { ...string, maxLength: 180 }, location },
};
const errors = {
  401: errorSchema,
  403: errorSchema,
  404: errorSchema,
  409: errorSchema,
  413: errorSchema,
  415: errorSchema,
  503: errorSchema,
};
const properties = { path, name: string, modifiedAt: timestamp, size: count };
const baseEntry = object({
  name: string,
  kind: { type: 'string', enum: ['folder', 'file'] },
  modifiedAt: timestamp,
  size: { ...count, nullable: true },
  preview: boolean,
  version: string,
  owner: string,
  groupId: count,
  mode: count,
});
const entry = { ...baseEntry, properties: { ...baseEntry.properties, blocked: boolean } };
const optionalText = { ...string, nullable: true };
const devices = array(
  object({
    device: string,
    type: string,
    size: { ...count, nullable: true },
    filesystem: optionalText,
    mountPath: optionalText,
    target: { ...location, nullable: true },
  }),
);

const id = { ...string, pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' };
const requiredPath = { ...path, minLength: 1 };
const action = { ...string, enum: fileActions };
const operation = object({
  id,
  action,
  path,
  destination: { ...string, nullable: true },
  at: timestamp,
  status: { ...string, enum: ['pending', 'verified', 'denied', 'unknown'] },
  code: { ...string, nullable: true },
});
const extraErrors = { ...errors, 409: errorSchema, 507: errorSchema };
const version = { ...string, maxLength: 180 };
const trashEntry = object({
  id,
  path: requiredPath,
  kind: { ...string, enum: ['file', 'folder'] },
  removedAt: timestamp,
  size: count,
});

const limits = object({
  transferMiB: { ...count, minimum: minimumLimits.transferMiB, maximum: maximumLimits.transferMiB },
  recoveryMiB: { ...count, minimum: minimumLimits.recoveryMiB, maximum: maximumLimits.recoveryMiB },
});

export const workspaceWriteSchemas = {
  getLimits: {
    tags: ['Workspace'],
    summary: 'Read the configured file limits',
    response: responses(limits),
  },
  setLimits: {
    tags: ['Workspace'],
    summary: 'Update the configured file limits',
    body: limits,
    response: responses(limits),
  },
  change: {
    tags: ['Workspace'],
    summary: 'Apply an audited workspace operation',
    body: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'action', 'path'],
      properties: {
        id,
        action: { ...action, enum: fileActions.filter((value) => value !== 'upload') },
        path: requiredPath,
        version,
        destination: requiredPath,
        content: { ...string, maxLength: 65_536 },
      },
    },
    response: { ...responses(operation), ...extraErrors },
  },
  upload: {
    tags: ['Workspace'],
    summary: 'Upload a binary file after choosing its destination',
    querystring: object({ id, path: requiredPath }),
    consumes: ['application/octet-stream'],
    response: { ...responses(operation), ...extraErrors },
  },
  download: {
    tags: ['Workspace'],
    summary: 'Download an approved regular file',
    querystring: object({ path: requiredPath }),
  },
  trash: {
    tags: ['Workspace'],
    summary: 'List recoverable workspace entries',
    response: { ...responses(object({ entries: array(trashEntry) })), ...extraErrors },
  },
  recent: {
    tags: ['Workspace'],
    summary: 'Read recent audited file operations',
    response: { ...responses(object({ entries: array(operation) })), ...extraErrors },
  },
  status: {
    tags: ['Workspace'],
    summary: 'Read an audited file operation',
    params: object({ id }),
    response: { ...responses(operation), ...extraErrors },
  },
};

export const workspaceSchemas = {
  locations: {
    tags: ['Workspace'],
    summary: 'List attached block devices and their File Manager locations',
    response: { ...responses(object({ devices: { ...devices, nullable: true } })), ...errors },
  },
  list: {
    tags: ['Workspace'],
    summary: 'List visible entries at a File Manager location',
    querystring: optionalPath,
    response: {
      ...responses(
        object({
          path,
          entries: array(entry),
          truncated: boolean,
          next: { ...string, nullable: true },
        }),
      ),
      ...errors,
    },
  },
  preview: {
    tags: ['Workspace'],
    summary: 'Preview an approved UTF-8 text file',
    querystring: {
      type: 'object',
      additionalProperties: false,
      properties: { path: requiredPath, location },
      required: ['path'],
    },
    response: {
      ...responses(object({ ...properties, content: string, version: string })),
      ...errors,
    },
  },
};
