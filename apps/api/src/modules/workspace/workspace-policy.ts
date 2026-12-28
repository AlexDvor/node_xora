import { AppError } from '../../common/errors/app-error.js';

export const previewBytes = 64 * 1024;

export function safeName(name: string) {
  return (
    !!name &&
    !name.startsWith('.') &&
    Buffer.byteLength(name) <= 255 &&
    !/[\/\\\x00-\x1f\x7f]/.test(name)
  );
}

export function previewable(name: string) {
  return /\.(txt|md|csv)$/i.test(name);
}

export function workspaceParts(path: string) {
  if (!path) return [];
  const parts = path.split('/');
  if (parts.length > 12 || !parts.every(safeName))
    throw new AppError('WORKSPACE_PATH_DENIED', 'Path is outside the visible workspace', 403);
  return parts;
}

export function workspaceFailure(error: unknown): never {
  if (error instanceof AppError) throw error;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'EEXIST' || code === 'ENOTEMPTY')
    throw new AppError('WORKSPACE_CONFLICT', 'The destination already exists', 409);
  if (code === 'ENOENT')
    throw new AppError('WORKSPACE_ENTRY_MISSING', 'Workspace entry unavailable', 404);
  if (code === 'EACCES' || code === 'EPERM' || code === 'ENOTDIR' || code === 'ELOOP')
    throw new AppError('WORKSPACE_PATH_DENIED', 'Workspace entry unavailable', 403);
  throw new AppError('WORKSPACE_UNAVAILABLE', 'Workspace is temporarily unavailable', 503);
}
