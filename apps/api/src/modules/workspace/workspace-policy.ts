import { AppError } from '../../common/errors/app-error.js';

export const previewBytes = 64 * 1024;
export const mediaPreviewBytes = 16 * 1024 * 1024;

export function safeName(name: string) {
  return (
    !!name &&
    !name.startsWith('.') &&
    Buffer.byteLength(name) <= 255 &&
    !/[\/\\\x00-\x1f\x7f]/.test(name)
  );
}

export function previewable(name: string) {
  return /\.(txt|md|csv|json|html?)$/i.test(name);
}

export function mediaPreviewType(name: string) {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (!name.includes('.')) return null;
  switch (extension) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'pdf':
      return 'application/pdf';
    default:
      return null;
  }
}

export function matchesMediaType(
  type: NonNullable<ReturnType<typeof mediaPreviewType>>,
  data: Buffer,
) {
  const header = data.toString('latin1', 0, 12);
  switch (type) {
    case 'image/jpeg':
      return header.startsWith('\xff\xd8\xff');
    case 'image/png':
      return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/gif':
      return header.startsWith('GIF87a') || header.startsWith('GIF89a');
    case 'image/webp':
      return header.startsWith('RIFF') && header.slice(8) === 'WEBP';
    case 'application/pdf':
      return /^%PDF-\d\.\d/.test(header);
  }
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
