import { AppError } from '../../common/errors/app-error.js';
import type { FastifyRequest } from 'fastify';
import { object, string } from '../../common/schemas/monitoring.schema.js';
import { workspaceParts } from '../workspace/workspace-policy.js';

export const fileScopeActions = ['read', 'create', 'edit', 'delete', 'permissions'] as const;
export type FileScopeAction = (typeof fileScopeActions)[number];
export type FileScope = {
  location: 'workspace' | 'home' | 'system';
  path: string;
  recursive: boolean;
  actions: FileScopeAction[];
};

export const fileScopesSchema = {
  type: 'array',
  nullable: true,
  maxItems: 40,
  items: object({
    location: { type: 'string', enum: ['workspace', 'home', 'system'] },
    path: { ...string, maxLength: 1024 },
    recursive: { type: 'boolean' },
    actions: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: { type: 'string', enum: fileScopeActions },
    },
  }),
};

export function validateFileScopes(scopes: FileScope[] | null) {
  for (const scope of scopes ?? []) workspaceParts(scope.path);
}

export function permits(
  scopes: FileScope[],
  location: string,
  path: string,
  action: FileScopeAction,
  traversal = false,
) {
  const target = workspaceParts(path);
  return scopes.some((scope) => {
    if (scope.location !== location || !scope.actions.includes(action)) return false;
    const root = workspaceParts(scope.path);
    if (traversal && target.length < root.length)
      return target.every((part, i) => part === root[i]);
    return (
      root.every((part, i) => part === target[i]) &&
      (scope.recursive || target.length <= root.length + (traversal ? 0 : 1))
    );
  });
}

export function requireFileScope(
  scopes: FileScope[],
  location: string,
  path: string,
  action: FileScopeAction,
  traversal = false,
) {
  if (!permits(scopes, location, path, action, traversal))
    throw new AppError('ACCESS_DENIED', 'This path is outside the member directory rules', 403);
}

export function permitsWorkspaceTree(
  scopes: FileScope[] | null,
  change: { action: string; path: string; destination?: string },
) {
  if (!scopes || !['copy', 'move', 'rename', 'trash'].includes(change.action)) return true;
  const recursive = scopes.filter(({ recursive }) => recursive);
  if (!permits(recursive, 'workspace', change.path, change.action === 'copy' ? 'read' : 'delete'))
    return false;
  return (
    change.action === 'trash' ||
    (change.destination !== undefined &&
      permits(recursive, 'workspace', change.destination, 'create'))
  );
}

export function enforceFileRequest(scopes: FileScope[], request: FastifyRequest) {
  const root = '/api/v1/files';
  const endpoint = request.routeOptions.url;
  if (!endpoint || (endpoint !== root && !endpoint.startsWith(root + '/'))) return;
  const query = request.query as { path?: string; location?: string };
  const read = request.method === 'GET' || request.method === 'HEAD';
  if (read) {
    if (
      endpoint === root + '/locations' ||
      endpoint === root + '/operations' ||
      endpoint === root + '/operations/:id'
    )
      return;
    if (
      endpoint === root ||
      ['/preview', '/media', '/pdf', '/download'].some((suffix) => endpoint === root + suffix)
    ) {
      requireFileScope(
        scopes,
        query.location ?? 'workspace',
        query.path ?? '',
        'read',
        endpoint === root,
      );
      return;
    }
  } else {
    const body = request.body as {
      path: string;
      location?: string;
      destination?: string;
      action?: string;
    };
    if (endpoint === root + '/upload' || endpoint === root + '/save-pdf') {
      requireFileScope(
        scopes,
        query.location ?? 'workspace',
        query.path ?? '',
        endpoint.endsWith('/upload') ? 'create' : 'edit',
      );
      return;
    }
    if (endpoint === root + '/system-text' || endpoint === root + '/permissions') {
      requireFileScope(
        scopes,
        endpoint.endsWith('/system-text') ? 'system' : (body.location ?? 'workspace'),
        body.path,
        endpoint.endsWith('/permissions') ? 'permissions' : 'edit',
      );
      return;
    }
    if (endpoint === root + '/operations') {
      const { action, path, destination } = body;
      if (action === 'create' || action === 'mkdir' || action === 'save' || action === 'trash') {
        requireFileScope(
          scopes,
          'workspace',
          path,
          action === 'save' ? 'edit' : action === 'trash' ? 'delete' : 'create',
        );
        return;
      }
      if ((action === 'copy' || action === 'move' || action === 'rename') && destination) {
        requireFileScope(scopes, 'workspace', path, action === 'copy' ? 'read' : 'delete');
        requireFileScope(scopes, 'workspace', destination, 'create');
        return;
      }
    }
    if (endpoint === root + '/operations/:id/acknowledge') return;
  }
  throw new AppError('ACCESS_DENIED', 'This operation is unavailable with directory rules', 403);
}
